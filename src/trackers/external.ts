/**
 * A provider that lives outside tdo: a program the user registers under `providers` in their own
 * config. tdo runs it once per operation, writes one JSON request to stdin, and reads one JSON
 * response from stdout. The protocol is documented in the README.
 */
import { spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import type { IssueQuery, IssueUpdate, NewIssue, RemoteIssue, Tracker, TrackerResult } from "./types.ts";

export const PROVIDER_PROTOCOL = 1;
export const PROVIDER_TIMEOUT_MS = 15_000;

export type ExternalOptions = { name: string; command: string[]; destination: string; options?: Record<string, unknown>; env?: NodeJS.ProcessEnv; timeoutMs?: number };

type Value = Record<string, unknown>;
const isObject = (value: unknown): value is Value => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function externalTracker(provider: ExternalOptions): Tracker {
  const { name, destination } = provider;
  const env = provider.env ?? process.env;
  /** A ref like `demo:ID` stands in for providers whose items have no URL. */
  const urlFor = (id: string, url: unknown) => (text(url) ? url : `${name}:${id}`);

  /** `failed` is the kind to report when the program's outcome can't be known. */
  function call<T>(method: string, params: object, read: (value: Value) => T | undefined, failed: "retryable" | "uncertain" = "retryable"): TrackerResult<T> {
    const [command, ...args] = provider.command;
    const home = env.HOME || os.homedir();
    const run = spawnSync(command!.startsWith("~/") ? path.join(home, command!.slice(2)) : command!, args, {
      input: JSON.stringify({ protocol: PROVIDER_PROTOCOL, method, destination, options: provider.options ?? {}, params }),
      encoding: "utf8",
      env,
      // Not the checkout: a provider must not pick up files from whatever repository tdo runs in.
      cwd: home,
      timeout: provider.timeoutMs ?? PROVIDER_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: 8 * 1024 * 1024,
    });
    const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "EACCES") return { ok: false, kind: "attention", message: `can't run tracker provider ${name}: ${run.error!.message}` };
    let reply: unknown;
    try { reply = JSON.parse(run.stdout); } catch { reply = undefined; }
    if (isObject(reply) && reply.ok === false && ["attention", "retryable", "uncertain"].includes(reply.kind as string)) {
      const message = reply.message === "unsupported" ? `provider ${name} doesn't support ${method}` : String(reply.message ?? `${method} failed`);
      return { ok: false, kind: reply.kind as "attention" | "retryable" | "uncertain", message };
    }
    if (!run.error && run.status === 0 && isObject(reply) && reply.ok === true) {
      const value = read(isObject(reply.value) ? reply.value : {});
      if (value !== undefined) return { ok: true, value };
    }
    const detail = run.error?.message ?? (run.stderr.trim().split("\n").at(-1) || (run.status ? `exit ${run.status}` : "unreadable response"));
    return { ok: false, kind: failed, message: `tracker provider ${name}: ${method}: ${detail}` };
  }

  const nothing = () => null;
  const mutate = (method: string, params: object): TrackerResult<void> => {
    const result = call(method, params, nothing);
    return result.ok ? { ok: true, value: undefined } : result;
  };
  function remote(value: unknown): RemoteIssue | undefined {
    if (!isObject(value) || !text(value.id) || !text(value.title) || (value.state !== "open" && value.state !== "closed")) return undefined;
    const labels = Array.isArray(value.labels) ? value.labels.filter(text) : [];
    return { id: value.id, url: urlFor(value.id, value.url), title: value.title, body: typeof value.body === "string" ? value.body : "", state: value.state, labels };
  }

  return {
    provider: name,
    check: () => mutate("check", {}),
    create: (issue: NewIssue) => call("create", issue, (value) => (text(value.id) ? { id: value.id, url: urlFor(value.id, value.url) } : undefined), "uncertain"),
    update: (id: string, issue: IssueUpdate) => mutate("update", { id, ...issue }),
    close: (id, reason, item) => mutate("close", { id, reason, item }),
    reopen: (id, item) => mutate("reopen", { id, item }),
    comment: (id, body, item) => mutate("comment", { id, body, item }),
    get: (id: string) => call("get", { id }, (value) => remote(value.issue)),
    list: (query: IssueQuery = {}) => call("list", query, (value) => {
      if (!Array.isArray(value.issues)) return undefined;
      const issues = value.issues.map(remote);
      return issues.every((issue) => issue !== undefined) ? (issues as RemoteIssue[]) : undefined;
    }),
    parseIssueUrl(url: string) {
      const result = call("parseUrl", { url: url.trim() }, (value) => (text(value.destination) && text(value.id) ? { destination: value.destination, id: value.id } : undefined));
      return result.ok ? result.value : undefined;
    },
  };
}
