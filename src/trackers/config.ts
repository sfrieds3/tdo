/**
 * Tracker configuration: the repo's committed `.tdo/config.json` `tracker` block, or the user's global
 * `tracker` default when the repo has none, merged with the user's `projects.<key>.tracker` overrides,
 * normalized, and checked against the user's approval.
 */
import { canonicalJson, normalizeTag, projectFromKey, readConfigLayer, readRepoConfig, sha256, updateConfig, type Config, type Item, type Project, type Status } from "../core.ts";

/** Built in; others are programs registered under `providers` in the user config. */
export const PROVIDERS = ["github"] as const;
export type Provider = string;
const PROVIDER_NAME = /^[a-z][a-z0-9-]*$/;
export const MODES = ["manual", "auto-on-tag"] as const;
export type Mode = (typeof MODES)[number];

/** What one source (repo file or user entry) may set. Every key optional. */
export type TrackerOverride = { provider?: Provider; repo?: string; mode?: Mode; tag?: string; labels?: string[]; closeOnDone?: boolean; options?: Record<string, unknown> };

export type Approval = "approved" | "unapproved" | "changed" | "user-only";

export type EffectiveTracker = {
  provider: Provider;
  /** `host/owner/repo` new issues go to; for an external provider, any string (default: the project key). */
  destination: string;
  /** External providers only: the program to run, and the config passed through to it. */
  command?: string[];
  options?: Record<string, unknown>;
  mode: Mode;
  tag: string;
  labels: string[];
  closeOnDone: boolean;
  origin: "repo" | "user" | "both" | "global";
  approval: Approval;
  /** Hash of the repo block that `tdo tracker approve` records; undefined for user-only trackers. */
  hash?: string;
  /** Which source set each key, for `tracker status`. */
  sources: Partial<Record<keyof TrackerOverride, "repo" | "user" | "global">>;
};

export type TrackerResolution =
  /** `reason` explains why a global default does not apply to this project. */
  | { kind: "none"; reason?: string }
  | { kind: "disabled" }
  | { kind: "invalid"; error: string }
  | { kind: "ok"; tracker: EffectiveTracker };

const DEFAULTS = { mode: "manual" as Mode, tag: "issue", labels: [] as string[], closeOnDone: true };
const REPO = /^(?:([A-Za-z0-9.-]+\.[A-Za-z]{2,}(?::\d+)?)\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** `OWNER/REPO` or `HOST/OWNER/REPO` → `host/owner/repo` (github.com when no host). */
export function normalizeDestination(value: string): string | undefined {
  const match = REPO.exec(value.trim().replace(/\.git$/i, ""));
  if (!match) return undefined;
  return `${(match[1] ?? "github.com").toLowerCase()}/${match[2]}/${match[3]}`;
}

/** Validates one source. Unknown keys are dropped so they never change behavior or the hash. */
export function parseOverride(value: unknown, where: string, providers: readonly string[] = PROVIDERS): TrackerOverride {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where}: "tracker" must be an object${where.includes(".tdo") ? "" : " or false"}.`);
  const raw = value as Record<string, unknown>;
  const out: TrackerOverride = {};
  const fail = (key: string, expected: string) => { throw new Error(`${where}: tracker.${key} must be ${expected}.`); };
  if (raw.provider !== undefined) {
    if (!providers.includes(raw.provider as string)) fail("provider", `one of: ${providers.join(", ")}`);
    out.provider = raw.provider as Provider;
  }
  if (raw.repo !== undefined) {
    if (typeof raw.repo !== "string" || !raw.repo.trim() || /[\0\r\n]/.test(raw.repo)) fail("repo", "a non-empty string");
    out.repo = (raw.repo as string).trim();
  }
  if (raw.mode !== undefined) {
    if (!(MODES as readonly unknown[]).includes(raw.mode)) fail("mode", `one of: ${MODES.join(", ")}`);
    out.mode = raw.mode as Mode;
  }
  if (raw.tag !== undefined) {
    const tag = typeof raw.tag === "string" ? normalizeTag(raw.tag) : undefined;
    if (!tag) fail("tag", "a non-empty tag");
    out.tag = tag;
  }
  if (raw.labels !== undefined) {
    if (!Array.isArray(raw.labels) || !raw.labels.every((label) => typeof label === "string" && label.trim())) fail("labels", "an array of non-empty strings");
    out.labels = (raw.labels as string[]).map((label) => label.trim());
  }
  if (raw.closeOnDone !== undefined) {
    if (typeof raw.closeOnDone !== "boolean") fail("closeOnDone", "a boolean");
    out.closeOnDone = raw.closeOnDone as boolean;
  }
  if (raw.options !== undefined) {
    if (!raw.options || typeof raw.options !== "object" || Array.isArray(raw.options)) fail("options", "an object");
    out.options = raw.options as Record<string, unknown>;
  }
  return out;
}

/** Where issues go when `repo` is unset: the project key, if it is `github.com/OWNER/REPO`. Other hosts must set `repo`. */
function defaultDestination(project: Project): string | undefined {
  const match = /^github\.com\/([^/]+)\/([^/]+)$/i.exec(project.key);
  return match ? `github.com/${match[1]}/${match[2]}` : undefined;
}

function resolveDestination(override: TrackerOverride, project: Project): string {
  if ((override.provider ?? "github") !== "github") return override.repo?.trim() ?? project.key;
  if (override.repo && !normalizeDestination(override.repo)) throw new Error("tracker.repo must be OWNER/REPO or HOST/OWNER/REPO.");
  const destination = override.repo ? normalizeDestination(override.repo) : defaultDestination(project);
  if (!destination) throw new Error(`can't derive a GitHub repo from project ${project.key}; set tracker.repo.`);
  return destination;
}

/** The value approval pins: the repo block with defaults applied and its destination resolved. */
export function approvalHash(repo: TrackerOverride, project: Project): string {
  const provider = repo.provider ?? "github";
  return sha256(canonicalJson({
    provider,
    destination: resolveDestination(repo, project),
    mode: repo.mode ?? DEFAULTS.mode,
    tag: repo.tag ?? DEFAULTS.tag,
    labels: [...(repo.labels ?? DEFAULTS.labels)].sort(),
    closeOnDone: repo.closeOnDone ?? DEFAULTS.closeOnDone,
    // Only when set, so existing approvals stay valid.
    ...(repo.options ? { options: repo.options } : {}),
  }));
}

type UserEntry = { override?: TrackerOverride; approved?: string; disabled: boolean };

function userEntry(config: Config, project: Project, where: string, providers: string[]): UserEntry {
  const raw = config.projects?.[project.key]?.tracker;
  if (raw === undefined) return { disabled: false };
  if (raw === false) return { disabled: true };
  const approved = (raw as { approved?: unknown })?.approved;
  if (approved !== undefined && typeof approved !== "string") throw new Error(`${where}: tracker.approved must be a string.`);
  const override = parseOverride(raw, where, providers);
  // An approval-only entry (from `tdo tracker approve`) is not an override.
  return { override: Object.keys(override).length ? override : undefined, approved: approved as string | undefined, disabled: false };
}

/** The program for a provider registered in the user config. Repository config can never supply one. */
function providerCommand(config: Config, name: string, where: string): string[] {
  const command = (config.providers?.[name] as { command?: unknown } | undefined)?.command;
  const fail = (expected: string) => { throw new Error(`${where}: providers.${name}.command must be ${expected}.`); };
  if (!Array.isArray(command) || !command.length || !command.every((part) => typeof part === "string" && part)) fail("a non-empty array of strings");
  const [program] = command as string[];
  // A relative path would resolve against whichever directory tdo happens to run in.
  if (program!.includes("/") && !program!.startsWith("/") && !program!.startsWith("~/")) fail("a program name on PATH or an absolute path");
  return command as string[];
}

/**
 * Merges tracker config for a project. A repo block replaces the global default entirely (no keys
 * carry over), and per-project user settings override either. Never throws; problems come back as `invalid`.
 */
export function resolveTracker(project: Project, config: Config, options: { configPath?: string } = {}): TrackerResolution {
  try {
    const repoConfig = project.root ? readRepoConfig(project.root) : undefined;
    const where = options.configPath ?? "config";
    const registered = Object.keys(config.providers ?? {}).filter((name) => PROVIDER_NAME.test(name) && name !== "github");
    const providers = [...PROVIDERS, ...registered];
    const user = userEntry(config, project, where, providers);
    if (user.disabled) return { kind: "disabled" };
    const repo = repoConfig?.tracker !== undefined ? parseOverride(repoConfig.tracker, repoConfig.file, providers) : undefined;
    const global = !repo && config.tracker !== undefined && config.tracker !== false ? parseOverride(config.tracker, where, providers) : undefined;
    // The default only names a destination: filing stays an explicit `tdo push`.
    if (global?.mode === "auto-on-tag") throw new Error(`${options.configPath ?? "config"}: the global tracker default can't set mode "auto-on-tag"; set it per project.`);
    if (!repo && !global && !user.override) return { kind: "none" };
    // Another provider's destination and options mean nothing, so an override that switches starts over.
    const base = repo ?? global;
    const switched = !!user.override?.provider && !!base?.provider && user.override.provider !== base.provider;
    const merged: TrackerOverride = { ...(switched ? {} : base), ...user.override };
    if (!merged.provider) throw new Error("tracker.provider is required.");
    const sources: EffectiveTracker["sources"] = {};
    for (const key of Object.keys(merged) as (keyof TrackerOverride)[]) sources[key] = user.override && key in user.override ? "user" : repo ? "repo" : "global";
    // A default that can't derive a destination here (a plain directory, say) just doesn't apply.
    if (global && !user.override && merged.provider === "github" && !merged.repo && !defaultDestination(project)) {
      return { kind: "none", reason: `the global tracker default needs tracker.repo for project ${project.key}` };
    }
    const hash = repo ? approvalHash(repo, project) : undefined;
    const approval: Approval = !repo ? "user-only" : user.approved === hash ? "approved" : user.approved ? "changed" : "unapproved";
    return {
      kind: "ok",
      tracker: {
        provider: merged.provider,
        destination: resolveDestination(merged, project),
        ...(merged.provider === "github" ? {} : { command: providerCommand(config, merged.provider, where), ...(merged.options ? { options: merged.options } : {}) }),
        mode: merged.mode ?? DEFAULTS.mode,
        tag: merged.tag ?? DEFAULTS.tag,
        labels: merged.labels ?? DEFAULTS.labels,
        closeOnDone: merged.closeOnDone ?? DEFAULTS.closeOnDone,
        origin: repo && user.override ? "both" : repo ? "repo" : global && !user.override ? "global" : "user",
        approval,
        hash,
        sources,
      },
    };
  } catch (error) {
    return { kind: "invalid", error: error instanceof Error ? error.message : String(error) };
  }
}

export function isApproved(tracker: EffectiveTracker): boolean {
  return tracker.approval === "approved" || tracker.approval === "user-only";
}

/** Records approval of the current repo block (`hash`), or removes it (`undefined`). Preserves everything else. */
export function setApproval(raw: Record<string, unknown>, projectKey: string, hash: string | undefined): Record<string, unknown> {
  const projects = { ...(raw.projects as Record<string, Record<string, unknown>> | undefined) };
  const entry = { ...projects[projectKey] };
  const tracker = { ...(entry.tracker as Record<string, unknown> | undefined) };
  if (hash) tracker.approved = hash;
  else delete tracker.approved;
  if (Object.keys(tracker).length) entry.tracker = tracker;
  else delete entry.tracker;
  if (Object.keys(entry).length) projects[projectKey] = entry;
  else delete projects[projectKey];
  const { projects: _previous, ...rest } = raw;
  return Object.keys(projects).length ? { ...rest, projects } : rest;
}

/**
 * Saves (`hash`) or revokes (`undefined`) an approval. Approvals are machine state, so they live in
 * `config.local.json`; a revoke also clears any legacy approval in `config.json`, which is only
 * rewritten when it actually holds one.
 */
export function saveApproval(projectKey: string, hash: string | undefined, env: NodeJS.ProcessEnv = process.env): void {
  updateConfig((raw) => setApproval(raw, projectKey, hash), env, undefined, { local: true });
  if (hash) return;
  const main = readConfigLayer("main", env) as { projects?: Record<string, { tracker?: unknown }> } | undefined;
  const tracker = main?.projects?.[projectKey]?.tracker;
  if (tracker && typeof tracker === "object" && "approved" in tracker) updateConfig((raw) => setApproval(raw, projectKey, undefined), env);
}

/** Foreign links need their own known user policy; approval hashes imply missing repository policy. */
export function statusPolicy(item: Item, current: string, status: Status, resolution: TrackerResolution, config: Config): boolean {
  if (item.project === current) return resolution.kind === "ok" ? resolution.tracker.closeOnDone : true;
  if (status === "doing" || !item.links.some((link) => ["open", "closed"].includes(link.state))) return false;
  const raw = config.projects?.[item.project]?.tracker;
  // Not the global default: a repo block we can't see from here would replace it.
  const foreign = resolveTracker(projectFromKey(item.project), { ...config, tracker: undefined });
  if (raw && typeof raw === "object" && !("approved" in raw) && foreign.kind === "ok") return foreign.tracker.closeOnDone;
  throw new Error(`${item.project}#${item.id}: tracker lifecycle policy is unknown; run from its project checkout or configure project tracker in your user config.`);
}
