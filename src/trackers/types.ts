/** Provider seam for explicit creation and one-way lifecycle delivery. */

import type { Item, ItemEvent } from "../core.ts";

/**
 * `attention`: the user must fix something (install/auth/permission), then explicitly retry.
 * `retryable`: an idempotent lifecycle operation (or authorized preflight) may be retried.
 * `uncertain`: a create may have taken effect; never recreate automatically.
 * Comments use retryable delivery too, with documented at-least-once semantics.
 */
export type FailureKind = "attention" | "retryable" | "uncertain";
export type TrackerResult<T> = { ok: true; value: T } | { ok: false; kind: FailureKind; message: string };

/** The whole item, sent to external providers so nothing is lost in translation to an issue. */
export type ItemPayload = Omit<Item, "links" | "projectId"> & { history: ItemEvent[] };

export type NewIssue = { title: string; body: string; labels: string[]; item?: ItemPayload };
/** Label changes ride along with an update; missing labels are created first. */
export type IssueUpdate = { title: string; body: string; addLabels?: string[]; removeLabels?: string[]; item?: ItemPayload };

/** An issue read back from the tracker. `state` is the issue's own, not the local link's. */
export type RemoteIssue = {
  /** Issue number as a string, matching `Link.externalId`. */
  id: string;
  url: string;
  title: string;
  body: string;
  state: "open" | "closed";
  labels: string[];
};

export type IssueQuery = { state?: "open" | "closed" | "all"; limit?: number };

export interface Tracker {
  readonly provider: string;
  /** Read-only health check: tool installed, authenticated for the destination's host. */
  check(): TrackerResult<void>;
  create(issue: NewIssue): TrackerResult<{ id: string; url: string }>;
  update(id: string, issue: IssueUpdate): TrackerResult<void>;
  close(id: string, reason: "completed" | "not planned", item?: ItemPayload): TrackerResult<void>;
  reopen(id: string, item?: ItemPayload): TrackerResult<void>;
  comment(id: string, body: string, item?: ItemPayload): TrackerResult<void>;
  /** Lists issues in the destination, newest activity first. Open issues unless `state` says otherwise. */
  list(query?: IssueQuery): TrackerResult<RemoteIssue[]>;
  /** Reads one issue by number. */
  get(id: string): TrackerResult<RemoteIssue>;
  /** Parses an issue URL into its destination and number, or undefined if it isn't one. */
  parseIssueUrl(url: string): { destination: string; id: string } | undefined;
}
