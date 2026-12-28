/**
 * Inbound tracker sync: read issues back and bring state and content into the local backlog.
 * Runs on the caller's machine; the store only persists results, and no database transaction
 * stays open while gh runs.
 */
import type { Store } from "../store.ts";
import { isApproved, type EffectiveTracker } from "./config.ts";
import { renderIssue } from "./content.ts";
import { providerLabel, trackerFor } from "./factory.ts";
import { refFor, type InboundPatch } from "../core.ts";
import type { Tracker } from "./types.ts";

export type PullAction =
  | { kind: "imported"; issue: string; title: string; id?: number }
  | { kind: "closed"; issue: string; id: number }
  | { kind: "updated"; issue: string; id: number; fields: string[] }
  | { kind: "skipped"; issue: string; id?: number; reason: string }
  | { kind: "error"; issue: string; id?: number; message: string };

export type PullResult = {
  dryRun: boolean;
  actions: PullAction[];
  imported: number;
  closed: number;
  updated: number;
  skipped: number;
  errors: number;
};

export type PullOptions = {
  env?: NodeJS.ProcessEnv;
  /** Maximum open issues to list for import (default 200). */
  limit?: number;
  /** Import issue labels as tags (default true). */
  labels?: boolean;
  dryRun?: boolean;
  tracker?: (destination: string) => Tracker;
};

/**
 * The issue body without the trailing file-reference paragraph tdo appends when it pushes, so a
 * pulled body lands in `item.body` and the reference stays in `fileRef`.
 */
export function inboundBody(remote: string, fileRef: string | null): string | null {
  const text = remote.trim();
  if (!fileRef) return text || null;
  const ref = `\`${fileRef}\``;
  if (text === ref) return null;
  if (text.endsWith(`\n\n${ref}`)) return text.slice(0, -(ref.length + 2)).trim() || null;
  return text || null;
}

/** Labels worth importing as tags: not the filing tag and not labels tdo always applies. */
export function importTags(labels: string[], config: Pick<EffectiveTracker, "tag" | "labels">): string[] {
  const managed = new Set([config.tag.toLowerCase(), ...config.labels.map((label) => label.toLowerCase())]);
  return labels.filter((label) => !managed.has(label.toLowerCase()));
}

/**
 * Reconciles every linked item in the project and imports open issues that have no link yet.
 * A link with queued local operations is left alone: local intent is delivered first. Content is
 * only pulled when the local item has not changed since the last successful delivery.
 */
export function pullProject(store: Store, projectKey: string, config: EffectiveTracker, options: PullOptions): PullResult {
  if (!isApproved(config)) throw new Error("tracker is not approved; run tdo tracker approve");
  const dryRun = !!options.dryRun;
  const actions: PullAction[] = [];
  const trackerOf = options.tracker ?? ((destination: string) => trackerFor(config, destination, options.env));
  const cache = new Map<string, Tracker>();
  const tracker = (destination: string): Tracker => {
    const cached = cache.get(destination.toLowerCase());
    if (cached) return cached;
    const created = trackerOf(destination);
    cache.set(destination.toLowerCase(), created);
    return created;
  };

  store.call("expireStaleClaims", projectKey);
  for (const item of store.call("listLinkedItems", projectKey)) {
    for (const link of item.links) {
      // Another provider's links aren't ours to read.
      if (link.provider !== config.provider) continue;
      if (!link.externalId || (link.state !== "open" && link.state !== "closed")) continue;
      const ref = refFor(link.provider, link.externalId);
      const pending = link.queued + link.attention;
      if (pending) {
        actions.push({ kind: "skipped", id: item.id, issue: ref, reason: `${pending} local operation${pending === 1 ? "" : "s"} queued; run tdo sync first` });
        continue;
      }
      const remote = tracker(link.destination).get(link.externalId);
      if (!remote.ok) {
        actions.push({ kind: "error", id: item.id, issue: ref, message: remote.message });
        continue;
      }
      const issue = remote.value;
      const patch: InboundPatch = {};
      const fields: string[] = [];
      if (issue.state === "closed") {
        if (link.state !== "closed") patch.state = "closed";
        if (item.status === "open" || item.status === "doing") patch.done = `closed on ${providerLabel(config.provider)}: ${issue.url}`;
      } else if (link.state === "closed") {
        // Reopened on the tracker: reflect it on the link, but never reopen the local item behind its back.
        patch.state = "open";
      }
      const unchanged = !link.syncedAt || item.updatedAt <= link.syncedAt;
      const contentDiffers = issue.title !== item.title || issue.body !== renderIssue(item, []).body;
      if (contentDiffers && !unchanged) {
        actions.push({ kind: "skipped", id: item.id, issue: ref, reason: "changed locally since the last sync; run tdo sync first" });
      } else if (contentDiffers) {
        if (issue.title !== item.title) {
          patch.title = issue.title;
          fields.push("title");
        }
        const body = inboundBody(issue.body, item.fileRef);
        if (body !== item.body) {
          patch.body = body;
          fields.push("body");
        }
      }
      if (patch.state === undefined && patch.title === undefined && patch.body === undefined && patch.done === undefined) continue;
      if (!dryRun) store.call("applyInbound", item, link.provider, patch);
      if (patch.done !== undefined) actions.push({ kind: "closed", id: item.id, issue: ref });
      if (fields.length) actions.push({ kind: "updated", id: item.id, issue: ref, fields });
    }
  }

  const destination = config.destination;
  const listed = tracker(destination).list({ state: "open", limit: options.limit ?? 200 });
  if (!listed.ok) {
    actions.push({ kind: "error", issue: destination, message: listed.message });
  } else {
    // One lookup for the whole page: a link in any project owns the issue, so pulling in one repo never duplicates it in another.
    const linked = new Set(store.call("listLinkedIssueIds", config.provider, destination));
    for (const issue of listed.value) {
      if (linked.has(issue.id)) continue;
      const tags = options.labels === false ? [] : importTags(issue.labels, config);
      if (dryRun) {
        actions.push({ kind: "imported", issue: refFor(config.provider, issue.id), title: issue.title });
        continue;
      }
      try {
        const item = store.call("importIssue", { project: projectKey, provider: config.provider, destination, externalId: issue.id, url: issue.url, title: issue.title, body: issue.body, tags, labels: tags });
        actions.push({ kind: "imported", id: item.id, issue: refFor(config.provider, issue.id), title: item.title });
      } catch (error) {
        actions.push({ kind: "error", issue: refFor(config.provider, issue.id), message: (error as Error).message });
      }
    }
  }

  const count = (kind: PullAction["kind"]) => actions.filter((action) => action.kind === kind).length;
  return { dryRun, actions, imported: count("imported"), closed: count("closed"), updated: count("updated"), skipped: count("skipped"), errors: count("error") };
}

export function formatPull(result: PullResult, provider = "github"): string {
  const would = result.dryRun ? "would " : "";
  const lines = result.actions.map((action) => {
    const target = action.id !== undefined ? `#${action.id} ` : "";
    switch (action.kind) {
      case "imported": return `${would}import ${action.issue}${action.id !== undefined ? ` as #${action.id}` : ""}: ${action.title}`;
      case "closed": return `${would}close #${action.id} (${action.issue} is closed on ${providerLabel(provider)})`;
      case "updated": return `${would}update #${action.id} (${action.issue}): ${action.fields.join(", ")}`;
      case "skipped": return `skip ${target}${action.issue}: ${action.reason}`;
      case "error": return `error ${target}${action.issue}: ${action.message}`;
    }
  });
  if (!lines.length) return "nothing to pull.";
  const summary = `${result.imported} imported, ${result.closed} closed, ${result.updated} updated, ${result.skipped} skipped, ${result.errors} error${result.errors === 1 ? "" : "s"}`;
  return [...lines, "", `${result.dryRun ? "would be: " : ""}${summary}`].join("\n");
}
