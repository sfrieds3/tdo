#!/usr/bin/env node
/**
 * tdo — per-project "fix later" backlog. See README.md.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { COMPLETION_SHELLS, completionHint, completionScript, isCompletionShell } from "./completion.ts";
import { floatingBackend, launchFloatingBrowser } from "./floating.ts";
import { launchRexWork, pickRexWork, rexWorkSetup } from "./rex-work.ts";
import { createStore, parseTarget, saveDbTarget, serveRpc, type Store } from "./store.ts";
import { isApproved, resolveTracker, saveApproval, statusPolicy, type EffectiveTracker, type TrackerResolution } from "./trackers/config.ts";
import { autoIntent, isHumanCommand } from "./trackers/auto.ts";
import { summarizeLinks, formatSyncSummary } from "./trackers/status.ts";
import { drainItems } from "./trackers/drain.ts";
import { pushItem, syncProject, formatSync, type PushResult } from "./trackers/sync.ts";
import { providerLabel, trackerFor } from "./trackers/factory.ts";
import { formatPull, pullProject } from "./trackers/pull.ts";
import {
  PRIORITIES,
  STATUS_FILTERS,
  formatCounts,
  formatEventLog,
  formatItemDetail,
  formatItemLine,
  formatGroupedList,
  byPriority,
  byStatusThenPriority,
  bySort,
  SORT_KEYS,
  parseSortKey,
  formatItemList,
  formatMarkdown,
  formatTrashLine,
  formatTrashedDetail,
  parseImport,
  DEFAULT_PER_PROJECT,
  DEFAULT_LIST_LIMIT,
  LIST_TRUNCATED,
  editorText,
  parseEditorText,
  getConfigPath,
  getLocalConfigPath,
  getDbPath,
  loadConfig,
  NotFoundError,
  type IdChange,
  parseBeforeDate,
  type ImportResult,
  parseQuickAdd,
  parseStatusFilter,
  projectFromKey,
  requirePriority,
  requireDueDate,
  resolveProject,
  itemRef,
  issueIdsFor,
  parseIssueRef,
  type Item,
  type Project,
  type SortKey,
  type Status,
  type StatusFilter,
  type TrashedItem,
} from "./core.ts";

const USAGE = `tdo — per-project backlog for things to fix later

usage:
  tdo                       in a terminal with fzf: browse and act on items (see keys below);
                            otherwise the same as tdo ls
  tdo add <title...> [-p PRIO] [-t TAGS] [-b BODY] [-f PATH[:LINE]] [--due DATE] [--source NAME]
                            (inline !high and #tag work too; -b - reads the body from stdin)
  tdo ls [-a] [-s STATUS] [-t TAGS] [-p PRIO] [-q TEXT] [-n N] [--linked] [--awaiting]
                            [--sort KEY] [--reverse] [--overdue]
                            N items (default ${DEFAULT_LIST_LIMIT}; 0 = all, no row cap)
                            --sort: priority, created, updated, status, id
                            --reverse inverts --sort, or the default listing order without it
                            -a groups by project, N items each (default ${DEFAULT_PER_PROJECT}; 0 = all)
                            ↗gh#42 filed as an issue, ↗… in progress, ↗! needs attention
                            --overdue: active items due before today
                            truncated results show a notice (stderr with --json)
  tdo show [id]             ids are per project: 3 or #3 here, NAME#3 or KEY#3 elsewhere;
                            a filed item also answers to gh#45 or its issue URL (PROVIDER:ID elsewhere)
  tdo log [id]              an item's history (status, priority and title changes), newest first
  tdo edit [id] [--title T] [-p PRIO] [-t +tag,~tag] [-b BODY] [-f REF] [--due DATE]
                            ~tag removes a tag (quote a leading ~: -t '~tag')
                            --due takes YYYY-MM-DD or none to clear it
                            no flags: edit title and body in $EDITOR; -b - reads stdin
  tdo start|done|drop|reopen [id...] [-m NOTE]
  tdo note [id] <text...>   add a note without changing status
  tdo merge <keeper> <dup...>
                            fold duplicates into the keeper: move their notes, tags, and
                            GitHub link (only when the keeper has none), then delete them
  tdo rm [id] [--purge]     move an item to the trash (recover it with tdo restore);
                            --purge permanently deletes it, or with no id empties
                            this project's trash (-a: every project)
  tdo trash [-a]            list trashed items
  tdo restore [id]          put a trashed item back
  tdo mv <id> --project KEY [--detach]
                            move an item to another project; --detach drops its issue link
  tdo prune [--before DATE] [--project KEY] [--dry-run] [--purge] [--backup FILE]
                            archive done/dropped items closed before DATE
                            (default: 90 days ago; DATE is YYYY-MM-DD or e.g. 30d);
                            prints a JSON backup, then moves them to the trash
                            (--purge: delete permanently). Never touches open items.
  tdo push [id...] [--attach URL | --force | --detach]
                            file items as GitHub issues (see tdo tracker)
  tdo sync [--retry]        drain saved tracker operations for this project
  tdo sync --pull [-n N] [--no-labels] [--dry-run]
                            import open issues and pull closed/title/body changes
                            from GitHub into this project (see tdo tracker)
  tdo tracker [status|approve|revoke] [--yes]
                            issue tracker config from .tdo/config.json and your approval
  tdo pick [-a] [-s STATUS] print the refs of items picked with fzf
                            (any command above picks with fzf when the id is left out)
  tdo work                  pick active work in Rex and open it in a new worktree tab
  tdo work setup            print the line to add to Rex's init.lua, then run rex config reload
  tdo count                 open-item summary for the current project
  tdo tags [-a]             tag counts for active items
  tdo tags --rename OLD NEW [-a]
                            rename a tag on every item that carries it
  tdo projects              all projects with active counts
  tdo project               show the resolved project key
  tdo paths                 show the database and config file locations
  tdo completion <shell>    print a completion script for zsh, bash, or fish
  tdo skill [--all | --claude | --pi | --agents] [--local | --global] [--overwrite]
                            install the agent skill (default: --agents --global)
  tdo db use <target>        validate and save a local path or ssh:// URI
  tdo db check               check connection and schema
  tdo migrate [--dry-run]   upgrade an older database (backs it up first) and print id changes
  tdo export [-a] [--md]    dump all matching items as JSON (default) or Markdown; no row cap
  tdo import [FILE] [--update] [--dry-run] [--merge]
                            load tdo export JSON or a Markdown checklist (stdin with -)
                            into this project; existing titles are skipped unless --update

browser keys (plain tdo, or tdo browse [-a] [-s all]):
  enter view · ctrl-e edit · ctrl-s start · ctrl-d done · ctrl-x drop · ctrl-r reopen
  alt-up/alt-down priority · alt-d delete · alt-n add the query as an item
  ctrl-a all projects · ctrl-t include closed · tab marks several · esc quit

options:
  --db TARGET     one-off database override (then TDO_DB, config db, default)
  --project KEY   use this project instead of resolving from the cwd
  -C DIR          resolve the project from DIR
  --json          machine-readable output (all commands)
  --no-sync       save lifecycle intent without contacting GitHub
  --no-float      keep the browser inline even with config floating: true
  -a, --all       across all projects (skill: all installation targets)

skill options:
  --claude        Claude Code skills directory
  --pi            Pi skills directory
  --agents        shared Agent Skills directory (default)
  --local         install at the Git repository root (honors -C DIR)
  -g, --global    install user-wide (default); cannot combine with --local
  --overwrite     replace existing skills at the selected destinations (including directory contents)

priorities: ${PRIORITIES.join(", ")} (prefixes and 0-3 accepted)
statuses:   ${STATUS_FILTERS.join(", ")} (ls default: active = open + doing)
files:      database $XDG_DATA_HOME/tdo/tdo.db (default ~/.local/share/tdo/tdo.db)
            config   $XDG_CONFIG_HOME/tdo/config.json (optional; keys: db, aliases, perProject, floating, worktree, issueIds, tracker, providers, projects)
            repo     .tdo/config.json at the repo root (optional; keys: project, tracker)
env:        TDO_DB, TDO_CONFIG, TDO_PROJECT, TDO_SOURCE (who is adding: cli, claude, codex, ...),
            TDO_FZF_OPTS (extra fzf flags), NO_COLOR / FORCE_COLOR`;

const OPTIONS = {
  db: { type: "string" },
  project: { type: "string" },
  C: { type: "string", short: "C" },
  json: { type: "boolean" },
  "no-float": { type: "boolean" },
  "no-sync": { type: "boolean" },
  pull: { type: "boolean" },
  "no-labels": { type: "boolean" },
  retry: { type: "boolean" },
  all: { type: "boolean", short: "a" },
  claude: { type: "boolean" },
  pi: { type: "boolean" },
  agents: { type: "boolean" },
  overwrite: { type: "boolean" },
  local: { type: "boolean" },
  global: { type: "boolean", short: "g" },
  priority: { type: "string", short: "p" },
  tags: { type: "string", short: "t", multiple: true },
  rename: { type: "string" },
  body: { type: "string", short: "b" },
  file: { type: "string", short: "f" },
  status: { type: "string", short: "s" },
  query: { type: "string", short: "q" },
  limit: { type: "string", short: "n" },
  sort: { type: "string" },
  reverse: { type: "boolean" },
  title: { type: "string" },
  message: { type: "string", short: "m" },
  md: { type: "boolean" },
  update: { type: "boolean" },
  "dry-run": { type: "boolean" },
  merge: { type: "boolean" },
  source: { type: "string" },
  linked: { type: "boolean" },
  awaiting: { type: "boolean" },
  overdue: { type: "boolean" },
  due: { type: "string" },
  attach: { type: "string" },
  force: { type: "boolean" },
  detach: { type: "boolean" },
  purge: { type: "boolean" },
  before: { type: "string" },
  backup: { type: "string" },
  yes: { type: "boolean", short: "y" },
  help: { type: "boolean", short: "h" },
} as const;

const STATUS_COMMANDS: Record<string, Status> = { start: "doing", done: "done", drop: "dropped", reopen: "open" };

class UsageError extends Error {}

/** A missing item, locally or (as a plain Error) from an SSH-store helper. */
function isNotFound(error: unknown): boolean {
  return error instanceof NotFoundError || (error instanceof Error && /^(?:remote tdo: )?No tdo item #\d+ in .+\.$/.test(error.message));
}

function isTrashNotFound(error: unknown): boolean {
  return error instanceof Error && /^(?:remote tdo: )?No trashed item #\d+/.test(error.message);
}

/** Interactive hooks, injectable for tests. Without them the CLI uses fzf and $EDITOR on a terminal. */
export type Interactive = {
  /** Shows `lines` (tab-separated: ref, then display text) and returns the picked refs; empty means cancelled. */
  pick?: (lines: string[], options: { multi: boolean; header: string; preview: string }) => string[];
  /** Opens `text` in an editor; returns the saved text, or undefined if cancelled. */
  edit?: (text: string) => string | undefined;
};

export type Io = {
  out: (text: string) => void;
  /** Warnings and progress; never mixed into --json stdout. Defaults to stderr. */
  err?: (text: string) => void;
  /** Asks a yes/no question on the terminal; undefined when there is none. Injectable for tests. */
  confirm?: (question: string) => boolean;
  /** stdin and stdout are a terminal; decides whether an item was added by a person. */
  tty?: boolean;
  /** Whether stdin is a terminal; `-b -` is refused then. Defaults to process.stdin.isTTY. */
  stdinIsTTY?: boolean;
  /** Reads all of stdin for `-b -`; injectable for tests. Defaults to reading fd 0. */
  readStdin?: () => string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  color?: boolean;
  /** Reads piped input for commands that accept stdin; injectable for tests. */
  stdin?: () => string;
  /** Plain `tdo` opens the fzf browser when true (a terminal with fzf); otherwise it lists. */
  interactive?: boolean;
  /** Runs fzf for the browser; injectable for tests. Returns fzf's exit status. */
  runFzf?: (args: string[], env: NodeJS.ProcessEnv) => number;
  /** The installed fzf's [major, minor]; injectable for tests. */
  fzfVersion?: () => number[] | undefined;
  /** Launches the browser in a separate terminal; injectable for tests. */
  runFloat?: typeof launchFloatingBrowser;
} & Interactive;

const MULTI_COMMANDS = new Set(["start", "done", "drop", "reopen", "pick", "push"]);
/** Recent history entries `tdo show` includes; `tdo log` prints all of them. */
const SHOW_EVENTS = 5;

/** `-b -` means "read the body from stdin"; anything else is the body itself. */
function bodyValue(value: string | undefined, io: Io): string | undefined {
  if (value !== "-") return value;
  if (io.stdinIsTTY ?? !!process.stdin.isTTY) throw new UsageError("cannot read the body from stdin: stdin is a terminal. Pipe the text in, or pass it as -b TEXT.");
  const text = (io.readStdin ?? (() => fs.readFileSync(0, "utf8")))();
  if (!text.trim()) throw new UsageError("the body read from stdin was empty.");
  return text;
}
/** Sources that mean a person typed the command (with a terminal attached). */

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

function onPath(name: string, env: NodeJS.ProcessEnv): boolean {
  return (env.PATH ?? "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, name)));
}

/** ctrl-n/ctrl-p always move the cursor, even when FZF_DEFAULT_OPTS (e.g. --history) rebinds them. */
const CURSOR_BINDS = ["--bind=ctrl-n:down", "--bind=ctrl-p:up"];

/** fzf over the items; reads its UI from /dev/tty, so stdin/stdout stay free for the item list and result. */
function fzfPick(env: NodeJS.ProcessEnv): Interactive["pick"] | undefined {
  if (!process.stdin.isTTY || !process.stderr.isTTY || !onPath("fzf", env)) return undefined;
  return (lines, { multi, header, preview }) => {
    const args = [
      "--ansi", "--delimiter=\t", "--with-nth=2..", "--no-sort", "--layout=reverse", "--height=60%",
      `--header=${header}`, `--preview=${preview}`, "--preview-window=right,55%,wrap",
      ...CURSOR_BINDS,
      ...(multi ? ["--multi", "--bind=ctrl-a:toggle-all"] : []),
    ];
    const extra = env.TDO_FZF_OPTS?.trim();
    const result = spawnSync("fzf", args, { input: lines.join("\n"), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], env: { ...env, FZF_DEFAULT_OPTS: [env.FZF_DEFAULT_OPTS, extra].filter(Boolean).join(" ") } });
    if (result.error) throw result.error;
    // 1 = no match, 130 = cancelled.
    if (result.status !== 0) return [];
    return result.stdout.split("\n").filter(Boolean).map((line) => line.split("\t")[0]!);
  };
}

function editorEdit(env: NodeJS.ProcessEnv): Interactive["edit"] | undefined {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const editor = env.VISUAL?.trim() || env.EDITOR?.trim() || "vi";
  return (text) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-edit-"));
    const file = path.join(dir, "item.md");
    try {
      fs.writeFileSync(file, `${text}\n`);
      const result = spawnSync(`${editor} ${shellQuote(file)}`, { shell: true, stdio: "inherit", env });
      if (result.status !== 0) return undefined;
      return fs.readFileSync(file, "utf8");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Whether to color output: FORCE_COLOR wins, then NO_COLOR, then whether stdout is a terminal. */
export function useColor(env: NodeJS.ProcessEnv, isTTY: boolean | undefined): boolean {
  const forceColor = env.FORCE_COLOR;
  if (forceColor !== undefined) return forceColor !== "0" && forceColor !== "false";
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  return !!isTTY;
}

/** A tdo id (`3`, `#3`, `name#3`) or a linked issue (`gh#45`, an issue URL). */
function isRef(value: string): boolean {
  return /^(?:.+#|#)?\d+$/.test(value.trim()) || !!parseIssueRef(value);
}

function requireRef(value: string | undefined): string {
  if (parseIssueRef(value ?? "")) return value!.trim();
  if (!/^(?:.+#|#)?\d+$/.test(value?.trim() ?? "") || /^(?:.*#|#)?0+$/.test(value!.trim())) throw new UsageError(`expected an item id, got ${JSON.stringify(value ?? "")}.`);
  return value!.trim();
}

/**
 * Splits `-t +a,~b,c` style edits into tags to add and remove. `~` or `-` removes; `+` or no prefix adds.
 * A leading `=` (from `-t=~b`, which short options don't support) is dropped.
 */
function tagEdits(values: string[] | undefined): { add: string[]; remove: string[] } {
  const add: string[] = [];
  const remove: string[] = [];
  for (const part of (values ?? []).flatMap((value) => value.replace(/^=/, "").split(","))) {
    const text = part.trim();
    if (/^[~-]/.test(text)) remove.push(text.slice(1));
    else if (text) add.push(text.replace(/^\+/, ""));
  }
  return { add, remove };
}

/** `--sort KEY`, validated with a usage error. */
function sortOption(value: string): SortKey {
  const key = parseSortKey(value);
  if (!key) throw new UsageError(`--sort must be one of: ${SORT_KEYS.join(", ")}, got ${JSON.stringify(value)}.`);
  return key;
}

type CliIO = { out: (text: string) => void; cwd: string; env: NodeJS.ProcessEnv };

/** Saved local paths must keep pointing at the checked file from any checkout. */
function savedTarget(value: string, cwd: string): string {
  const target = value.trim();
  if (parseTarget(target).kind === "ssh" || target === ":memory:") return target;
  const expanded = target === "~" ? os.homedir() : target.startsWith("~/") ? path.join(os.homedir(), target.slice(2)) : target;
  return path.resolve(cwd, expanded);
}

function dbCommand(args: string[], dbPath: string, io: CliIO, json: boolean): number {
  const emit = (data: unknown, text: string) => io.out(json ? JSON.stringify(data, null, 2) : text);
  if (args[0] === "use" && args.length === 2) {
    const target = savedTarget(args[1], io.cwd);
    const store = createStore(target, { env: io.env });
    try { store.call("check"); } finally { store.close(); }
    saveDbTarget(target, io.env);
    emit({ db: target }, `database saved: ${target}`);
    return 0;
  }
  if (args[0] === "check" && args.length === 1) {
    const store = createStore(dbPath, { env: io.env });
    try {
      const result = store.call("check");
      emit({ db: dbPath, ...result }, `${dbPath}: connected, schema v${result.schema}.`);
    } finally { store.close(); }
    return 0;
  }
  throw new UsageError("usage: tdo db use <target> | tdo db check");
}

/** Preflight replacements, including guarding against deleting the bundle itself. */
function skillLinkStatus(source: string, destination: string, overwrite: boolean): "installed" | "already-installed" | "updated" {
  let existing: fs.Stats;
  try {
    existing = fs.lstatSync(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "installed";
    throw error;
  }
  if (existing.isSymbolicLink() && path.resolve(path.dirname(destination), fs.readlinkSync(destination)) === path.resolve(source)) return "already-installed";
  if (!overwrite) throw new Error(`Refusing to replace ${destination}; it already exists. Move it aside or use --overwrite to replace it with the bundled tdo skill.`);
  if (existing.isDirectory()) {
    const relative = path.relative(fs.realpathSync(destination), fs.realpathSync(source));
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
      throw new Error(`Refusing to overwrite ${destination}; it contains the bundled tdo skill.`);
    }
  }
  return "updated";
}

type SkillOptions = { all?: boolean; claude?: boolean; pi?: boolean; agents?: boolean; local?: boolean; global?: boolean; overwrite?: boolean; C?: string };

/** Resolve local installs from the Git root, not whichever subdirectory was used. */
function skillRoot(io: CliIO, options: SkillOptions): string {
  if (!options.local) return io.env.HOME || os.homedir();
  const cwd = options.C ? path.resolve(io.cwd, options.C) : io.cwd;
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, env: io.env, encoding: "utf8" });
  if (git.error || git.status !== 0 || !git.stdout.trim()) throw new UsageError("tdo skill --local requires a Git repository (use -C DIR to select one).");
  return git.stdout.trim();
}

/** Link selected agent locations, replacing existing content only with explicit opt-in. */
function skillCommand(args: string[], io: CliIO, json: boolean, options: SkillOptions): number {
  if (args.length && (args.length !== 1 || args[0] !== "install")) throw new UsageError("usage: tdo skill [--all | --claude | --pi | --agents] [--local | --global] [--overwrite]");
  if (options.local && options.global) throw new UsageError("Choose either --local or --global, not both.");
  const source = fileURLToPath(new URL("../skills/tdo/", import.meta.url));
  // Validate the bundle and every destination before creating anything.
  fs.accessSync(path.join(source, "SKILL.md"), fs.constants.R_OK);
  const root = skillRoot(io, options);
  const targets = {
    agents: ".agents/skills",
    claude: ".claude/skills",
    pi: options.local ? ".pi/skills" : ".pi/agent/skills",
  };
  const selected = (Object.keys(targets) as (keyof typeof targets)[]).filter((target) => options.all || options[target]);
  if (!selected.length) selected.push("agents");
  const installations = selected.map((target) => {
    const destination = path.join(root, targets[target], "tdo");
    return { target, destination, status: skillLinkStatus(source, destination, !!options.overwrite) };
  });
  for (const installation of installations) {
    if (installation.status === "already-installed") continue;
    fs.mkdirSync(path.dirname(installation.destination), { recursive: true });
    if (installation.status === "updated") fs.rmSync(installation.destination, { recursive: true });
    // Without --overwrite, symlinkSync refuses replacement even after preflight.
    fs.symlinkSync(source, installation.destination, "dir");
  }
  io.out(json ? JSON.stringify({ source, scope: options.local ? "local" : "global", installations }, null, 2) : [
    ...installations.map(({ status, destination }) => `${status === "already-installed" ? "already installed" : status}: ${destination}`),
    "Restart your agent or reload its skills to pick it up.",
  ].join("\n"));
  return 0;
}

/** Recovery actions must also offer closed items; ordinary push only offers active ones. */
function pickerDefaultStatus(command: string, values: { attach?: string; detach?: boolean }): StatusFilter {
  if (command === "reopen") return "closed";
  if (command === "push" && (values.detach || values.attach)) return "all";
  return "active";
}

export function run(argv: string[], io: Io): number {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [command = io.interactive && !values.json ? "browse" : "ls", ...args] = positionals;
  if (values.help || command === "help") {
    io.out(USAGE);
    return 0;
  }
  const json = !!values.json;
  if (command === "completion") {
    if (args.length !== 1) throw new UsageError(`usage: tdo completion ${COMPLETION_SHELLS.join("|")}`);
    const shell = args[0]!;
    if (!isCompletionShell(shell)) throw new UsageError(`unsupported shell: ${shell} (choose ${COMPLETION_SHELLS.join(", ")})`);
    io.out(completionScript(shell)!);
    (io.err ?? ((text: string) => console.error(text)))(completionHint(shell));
    return 0;
  }
  if (command === "skill") return skillCommand(args, io, json, values);
  const emit = (data: unknown, text: string) => io.out(json ? JSON.stringify(data, null, 2) : text);
  const cwd = values.C ? path.resolve(io.cwd, values.C) : io.cwd;
  const config = loadConfig(io.env);
  // Lazy (some commands never need it) and memoized: resolution spawns git.
  let resolvedProject: Project | undefined;
  const project = (): Project => (resolvedProject ??= values.project ? projectFromKey(values.project) : resolveProject(cwd, { env: io.env, config }));
  const dbPath = values.db ?? getDbPath(io.env, { config });

  if (command === "project") {
    const resolved = project();
    emit(resolved, resolved.key);
    return 0;
  }
  if (command === "paths") {
    const paths = { db: dbPath, config: getConfigPath(io.env), configExists: fs.existsSync(getConfigPath(io.env)), localConfig: getLocalConfigPath(io.env), localConfigExists: fs.existsSync(getLocalConfigPath(io.env)) };
    emit(paths, `db:     ${paths.db}\nconfig: ${paths.config}${paths.configExists ? "" : " (not present)"}\nlocal:  ${paths.localConfig}${paths.localConfigExists ? "" : " (not present)"}`);
    return 0;
  }

  if (command === "browse") {
    const status = values.status ? parseStatusFilter(values.status) : "active";
    const backend = config.floating && !values["no-float"] && !json ? floatingBackend(io.env) : undefined;
    if (backend) {
      const child = [process.execPath, ...process.execArgv, fileURLToPath(import.meta.url), "browse", "--no-float",
        "--db", savedTarget(dbPath, io.cwd), "--project", project().key, "-C", cwd, "-s", status,
        ...(values.all ? ["-a"] : [])];
      return (io.runFloat ?? launchFloatingBrowser)({ backend, command: child, cwd: io.cwd, env: io.env });
    }
    return browse(io, { all: !!values.all, status, project: values.project, cwd: values.C ? cwd : undefined, db: dbPath });
  }

  if (command === "work" && args.length === 1 && args[0] === "setup") {
    const lua = rexWorkSetup();
    emit({ lua }, lua);
    return 0;
  }

  if (command === "db") return dbCommand(args, dbPath, io, json);
  const warn = io.err ?? ((text: string) => console.error(text));
  const tracker = (): TrackerResolution => resolveTracker(project(), config, { configPath: getConfigPath(io.env) });
  if (command === "tracker") return trackerCommand(args, { io, json, emit, warn, project: project(), tracker: tracker(), yes: !!values.yes, dbPath });
  const db = createStore(dbPath, { env: io.env });
  if (command === "migrate") {
    try {
      const result = db.call("migrate", !!values["dry-run"]);
      const renamed = result.changes.filter((row: IdChange) => row.from !== row.to).map((row: IdChange) => `  ${row.project}  #${row.from} -> #${row.to}  ${row.title}`);
      const moved = result.notesMoved ? [`${values["dry-run"] ? "would move" : "moved"} ${result.notesMoved} status note${result.notesMoved === 1 ? "" : "s"} out of item bodies.`] : [];
      emit(result, [
        result.from === result.to ? `${dbPath}: already at schema v${result.to}.` : `${dbPath}: ${values["dry-run"] ? "would upgrade" : "upgraded"} schema v${result.from} -> v${result.to}.`,
        ...(result.backup ? [`backup: ${result.backup}`] : []),
        ...(result.from === result.to ? [] : [...(renamed.length ? ["id changes:", ...renamed] : ["no ids changed."]), ...moved]),
      ].join("\n"));
      return 0;
    } finally { db.close(); }
  }

  /** Item ids are per project: `3` / `#3` here, `name#3` or `host/owner/repo#3` elsewhere. */
  const find = (value: string | undefined) => db.call("findItem", requireRef(value), project().key);
  const color = !json && !!io.color;
  const all = !!values.all;
  /** This tdo invocation, for fzf preview commands; resolved only when a picker actually runs. */
  const self = () => [process.execPath, ...process.execArgv, process.argv[1] ?? "tdo", "--db", dbPath, "--project", project().key].map(shellQuote).join(" ");

  /** Items named on the command line, or picked with fzf when there are none. */
  const targets = (refs: string[] = args): Item[] => {
    if (refs.length) return refs.map(find);
    const pick = io.pick ?? fzfPick(io.env);
    if (!pick) throw new UsageError(`tdo ${command} needs an item id (or install fzf and run it in a terminal to pick one).`);
    const status = parseStatusFilter(values.status ?? pickerDefaultStatus(command, values));
    const items = db.call("listItems", { project: all ? undefined : project().key, status, limit: 0 }).sort((a, b) => (all ? a.project.localeCompare(b.project) : 0) || byStatusThenPriority(a, b));
    if (!items.length) throw new Error(`nothing to pick from${all ? "" : ` in ${project().key}`}.`);
    const lines = items.map((item) => `${item.project}#${item.id}\t${formatItemLine(item, { showProject: all, color: true, issueIds: issueIdsFor(config, item.project) })}`);
    const multi = MULTI_COMMANDS.has(command);
    const header = `tdo ${command}${all ? " (all projects)" : ` · ${project().key}`}${multi ? " · tab to mark several" : ""}`;
    const picked = pick(lines, { multi, header, preview: `${self()} show {1}` });
    if (!picked.length) throw new Cancelled();
    return picked.map((ref) => db.call("findItem", ref, project().key));
  };
  const one = (refs: string[] = args): Item => {
    const picked = targets(refs);
    if (picked.length > 1) throw new UsageError(`tdo ${command} takes one item.`);
    return picked[0]!;
  };
  const findTrashed = (ref: string): TrashedItem => db.call("findTrashItem", requireRef(ref), project().key);
  /** Trashed items named on the command line, or picked with fzf when there are none. */
  const trashTargets = (refs: string[] = args): TrashedItem[] => {
    if (refs.length) return refs.map(findTrashed);
    const pick = io.pick ?? fzfPick(io.env);
    if (!pick) throw new UsageError(`tdo ${command} needs an item id (or install fzf and run it in a terminal to pick one).`);
    const entries = db.call("listTrash", all ? undefined : project().key);
    if (!entries.length) throw new Error(`trash is empty${all ? "" : ` in ${project().key}`}.`);
    const lines = entries.map((entry) => `${entry.project}#${entry.id}\t${formatTrashLine(entry, { showProject: all, color: true })}`);
    const picked = pick(lines, { multi: false, header: `tdo ${command} · trashed items${all ? " (all projects)" : ` · ${project().key}`}`, preview: `${self()} show {1}` });
    if (!picked.length) throw new Cancelled();
    return picked.map(findTrashed);
  };
  // Resolved lazily, inside the command's error handling, and only by commands that need it.
  let cached: TrackerResolution | undefined;
  const resolved = (): TrackerResolution => {
    if (cached) return cached;
    cached = tracker();
    if (cached.kind === "invalid" && !["push", "sync"].includes(command)) warn(`tdo: invalid tracker config: ${cached.error}`);
    return cached;
  };
  const intentFor = (itemProject = project().key) => {
    if (itemProject !== project().key) return undefined;
    const resolution = resolved();
    return autoIntent(resolution.kind === "ok" ? resolution.tracker : undefined, isHumanCommand(!!io.tty, values.source || io.env.TDO_SOURCE || "cli"));
  };
  const afterMutation = (items: Item[]) => {
    for (const item of items) if (item.links.some((link) => link.state === "awaiting-approval")) warn(`#${item.id} matches the tracker tag — awaiting approval: run 'tdo push ${item.id}'.`);
    if (values["no-sync"]) return;
    const resolution = resolved();
    if (resolution.kind !== "ok") return;
    if (!isApproved(resolution.tracker)) {
      if (items.some((item) => item.links.length)) warn(`tdo: tracker ${resolution.tracker.approval}; operations remain queued; run tdo tracker approve.`);
      return;
    }
    // This checkout cannot approve another project's repository configuration.
    const currentItems = items.filter((item) => item.project === project().key);
    const pending = currentItems.find((item) => item.links.some((link) => link.state === "pending"));
    const refreshed = currentItems.flatMap((item) => {
      if (item !== pending) return [item];
      try {
        const result = pushItem(db, item, resolution.tracker, { warn, env: io.env, noSync: true });
        if (result.error) warn(`tdo: ${result.error}`);
        const fresh = db.call("getItem", item);
        return fresh ? [fresh] : [];
      } catch (error) { warn(`tdo: #${item.id}: filing paused: ${(error as Error).message}; local change saved.`); return []; }
    });
    drainItems(db, refreshed, resolution.tracker, { warn, env: io.env, limit: 5 });
  };
  try {
    switch (command) {
      case "work": {
        if (args.length || all || values.project || values.status) throw new UsageError("usage: tdo work (active items in the current checkout only)");
        const key = project().key;
        const items = db.call("listItems", { project: key, status: "active", limit: 0 }).sort(byStatusThenPriority);
        if (!items.length) {
          emit(null, `No active items in ${key}.`);
          return 0;
        }
        const context = { cwd, env: io.env };
        const selection = pickRexWork(context, key, items);
        if (!selection) throw new Cancelled();
        const item = db.call("getItemByNumber", key, selection.id);
        if (!item || (item.status !== "open" && item.status !== "doing")) throw new Error("the selected item is no longer active.");
        // Use the source checkout for the same project and repo tracker policy, rather than forcing --project.
        const projectEnv = io.env.TDO_PROJECT ? `TDO_PROJECT=${shellQuote(io.env.TDO_PROJECT)} ` : "";
        const configEnv = `TDO_CONFIG=${shellQuote(path.resolve(io.cwd, getConfigPath(io.env)))} `;
        const close = `${projectEnv}${configEnv}tdo done ${item.id} -C ${shellQuote(cwd)} --db ${shellQuote(savedTarget(dbPath, io.cwd))} -m "<what changed>"`;
        const prompt = ["Work on this tdo item in the current worktree. Keep local tdo IDs out of commit messages, PR text, and branch names.",
          `When it is fixed, close it with \`${close}\`.`, formatItemDetail(item)].join("\n\n");
        const created = launchRexWork(context, selection, prompt);
        // Mark it only after Rex confirms the tab; skip items that are no longer open.
        try {
          if (db.call("getItem", item)?.status === "open") db.call("setStatus", item, "doing", undefined, false);
        } catch (error) {
          warn(`tdo: opened the Rex tab but could not mark #${item.id} doing: ${(error as Error).message}`);
        }
        emit({ ...created, id: item.id, branch: selection.branch, launch: selection.launch }, `Opened Rex tab in ${created.worktree} for #${item.id} ${item.title}`);
        return 0;
      }
      case "add": {
        const quick = parseQuickAdd(args.join(" "));
        if (!quick.title) throw new UsageError("tdo add needs a title.");
        const source = values.source || io.env.TDO_SOURCE || "cli";
        const item = db.call("addItem", {
          project: project(),
          title: quick.title,
          priority: values.priority ? requirePriority(values.priority) : quick.priority,
          tags: [...quick.tags, ...(values.tags ?? [])],
          body: bodyValue(values.body, io),
          fileRef: values.file,
          dueDate: values.due === undefined ? undefined : requireDueDate(values.due),
          source,
          sessionId: io.env.TDO_SESSION_ID,
          host: os.hostname().split(".")[0],
          createdByHuman: isHumanCommand(!!io.tty, source),
        }, intentFor());
        emit(item, `added ${formatItemLine(item)}`);
        afterMutation([item]);
        return 0;
      }
      case "ls":
      case "list": {
        if (args.length) throw new UsageError(`unexpected argument: ${args[0]}`);
        const limit = values.limit === undefined ? undefined : Number(values.limit);
        if (limit !== undefined && !(Number.isSafeInteger(limit) && limit >= 0)) throw new UsageError(`-n must be a non-negative integer within the safe range, got ${JSON.stringify(values.limit)}.`);
        const filter = {
          project: all ? undefined : project().key,
          status: parseStatusFilter(values.status),
          tags: values.tags,
          minPriority: values.priority ? requirePriority(values.priority) : undefined,
          query: values.query,
          ...(values.linked ? { linked: true } : {}),
          ...(values.awaiting ? { awaiting: true } : {}),
          ...(values.overdue ? { overdue: true } : {}),
        };
        // Undefined unless asked for, so the default ordering stays exactly as the database returns it.
        const compare = values.sort !== undefined ? bySort(sortOption(values.sort), !!values.reverse) : undefined;
        // --reverse alone inverts the default listing instead of picking a sort key.
        const reverseOnly = !!values.reverse && values.sort === undefined;
        if (!all) {
          const cap = limit ?? DEFAULT_LIST_LIMIT;
          // A custom (or inverted) order must see every match before the row cap, or the cap would keep the wrong rows.
          const found = compare
            ? db.call("listItems", { ...filter, limit: 0 }).sort(compare)
            : reverseOnly
              ? db.call("listItems", { ...filter, limit: 0 }).reverse()
              : db.call("listItems", { ...filter, limit: cap === 0 ? 0 : Math.min(cap + 1, Number.MAX_SAFE_INTEGER) });
          const truncated = cap > 0 && found.length > cap;
          const items = truncated ? found.slice(0, cap) : found;
          emit(items, formatItemList(items, { color, truncated, issueIds: issueIdsFor(config, project().key) }));
          if (json && truncated) (io.err ?? console.error)(`tdo: ${LIST_TRUNCATED}`);
          return 0;
        }
        // Across projects, -n (or the config's perProject) caps each project's group.
        const perProject = limit ?? config.perProject ?? DEFAULT_PER_PROJECT;
        const items = db.call("listItems", { ...filter, limit: 0 });
        if (json) {
          const counts = new Map<string, number>();
          const ordered = items.sort(compare ?? byPriority);
          if (reverseOnly) ordered.reverse();
          const shown = ordered.filter((item) => {
            const seen = (counts.get(item.project) ?? 0) + 1;
            counts.set(item.project, seen);
            return perProject === 0 || seen <= perProject;
          });
          emit(shown, "");
          if (shown.length < items.length) (io.err ?? console.error)(`tdo: ${LIST_TRUNCATED}`);
          return 0;
        }
        emit(items, formatGroupedList(items, { perProject, color, compare, reverse: reverseOnly, issueIds: (key) => issueIdsFor(config, key) }));
        return 0;
      }
      case "_fzf": {
        // Internal helpers for the fzf browser: _fzf <action> <state-file> [refs...]
        const [action, stateFile, ...refs] = args;
        if (!action || !stateFile) throw new UsageError("tdo _fzf is internal; run plain `tdo` instead.");
        const state = readState(stateFile);
        const scope = state.all ? undefined : project().key;
        switch (action) {
          case "feed": {
            const items = db.call("listItems", { project: scope, status: state.status, limit: 0 }).sort((a, b) => (state.all ? byProjectFirst(a, b, project().key) : 0) || byStatusThenPriority(a, b));
            io.out(items.map((item) => `${item.project}#${item.id}\t${formatItemLine(item, { showProject: state.all, color: true, issueIds: issueIdsFor(config, item.project) })}`).join("\n"));
            return 0;
          }
          case "header":
            io.out(browseHeader(state, project().key));
            return 0;
          case "toggle-all":
            writeState(stateFile, { ...state, all: !state.all });
            return 0;
          case "toggle-closed":
            writeState(stateFile, { ...state, status: state.status === "active" ? "all" : "active" });
            return 0;
          case "raise":
          case "lower":
            for (const ref of refs) {
              const item = db.call("findItem", ref, project().key);
              const index = PRIORITIES.indexOf(item.priority) + (action === "raise" ? -1 : 1);
              if (index >= 0 && index < PRIORITIES.length) db.call("updateItem", item, { priority: PRIORITIES[index] });
            }
            return 0;
          case "delete": {
            const items = refs.map((ref) => db.call("findItem", ref, project().key));
            if (!items.length) return 0;
            const answer = askTty(`delete ${items.length === 1 ? `${itemRef(items[0]!, { showProject: true })} ${items[0]!.title}` : `${items.length} items`}? [y/N] `);
            if (/^y(es)?$/i.test(answer.trim())) for (const item of items) deleteWithWarning(db, item, warn);
            return 0;
          }
          default:
            throw new UsageError(`unknown _fzf action: ${action}`);
        }
      }
      case "pick": {
        io.out(targets().map((item) => (all || item.project !== project().key ? `${item.project}#${item.id}` : String(item.id))).join("\n"));
        return 0;
      }
      case "show": {
        if (args.length > 1) throw new UsageError("tdo show takes one item.");
        if (args.length) {
          try {
            const item = one();
            const events = db.call("listEvents", item, SHOW_EVENTS);
            emit({ ...item, events }, formatItemDetail(item, events));
            return 0;
          } catch (error) {
            // Only a missing item falls back to the trash; other errors (bad ref, usage) still surface.
            if (!isNotFound(error)) throw error;
            // A trashed item still answers by id, explaining where it went and how to restore it.
            let trashed: TrashedItem | undefined;
            try { trashed = findTrashed(args[0]!); } catch (trashError) {
              if (!isTrashNotFound(trashError)) throw trashError;
            }
            if (!trashed) throw error;
            emit(trashed, formatTrashedDetail(trashed));
            return 0;
          }
        }
        const item = one();
        const events = db.call("listEvents", item, SHOW_EVENTS);
        emit({ ...item, events }, formatItemDetail(item, events));
        return 0;
      }
      case "log": {
        const item = one();
        const events = db.call("listEvents", item);
        emit(events, formatEventLog(item, events));
        return 0;
      }
      case "edit": {
        const selected = targets();
        if (selected.length > 1) {
          const unsupported = [
            values.title !== undefined ? "--title" : undefined,
            values.body !== undefined ? "-b/--body" : undefined,
            values.file !== undefined ? "-f/--file" : undefined,
            values.due !== undefined ? "--due" : undefined,
          ].filter((name): name is string => !!name);
          if (unsupported.length) throw new UsageError(`tdo edit with several ids only supports -p/--priority and -t/--tags (not ${unsupported.join(", ")}).`);
          if (values.priority === undefined && values.tags === undefined) throw new UsageError("tdo edit with several ids needs -p/--priority or -t/--tags; the editor edits one item at a time.");
          const tags = tagEdits(values.tags);
          const priority = values.priority ? requirePriority(values.priority) : undefined;
          const items = selected.map((target) => db.call("updateItem", target, { priority, addTags: tags.add, removeTags: tags.remove }, intentFor(target.project)));
          emit(items, items.map((item) => `updated ${formatItemLine(item)}`).join("\n"));
          afterMutation(items);
          return 0;
        }
        const target = selected[0]!;
        const flagged = [values.title, values.priority, values.body, values.file, values.tags, values.due].some((value) => value !== undefined);
        if (!flagged) {
          const edit = io.edit ?? editorEdit(io.env);
          if (!edit) throw new UsageError("tdo edit needs flags such as --title or -p when not run in a terminal.");
          const text = edit(editorText(target));
          if (text === undefined) throw new Cancelled();
          const { title, body } = parseEditorText(text);
          if (!title) throw new Error("title must not be empty; nothing changed.");
          if (title === target.title && body === (target.body ?? null)) {
            emit(target, `unchanged ${formatItemLine(target, { color })}`);
            return 0;
          }
          const item = db.call("updateItem", target, { title, body }, intentFor(target.project));
          emit(item, `updated ${formatItemLine(item, { color })}`);
          afterMutation([item]);
          return 0;
        }
        const tags = tagEdits(values.tags);
        const item = db.call("updateItem", target, {
          title: values.title,
          priority: values.priority ? requirePriority(values.priority) : undefined,
          body: bodyValue(values.body, io),
          fileRef: values.file,
          dueDate: values.due === undefined ? undefined : requireDueDate(values.due),
          addTags: tags.add,
          removeTags: tags.remove,
        }, intentFor(target.project));
        emit(item, `updated ${formatItemLine(item)}`);
        afterMutation([item]);
        return 0;
      }
      case "start":
      case "done":
      case "drop":
      case "reopen": {
        const selected = targets();
        // Resolve every policy before the first write: a later foreign target may be unsafe.
        const policies = selected.map((target) => statusPolicy(target, project().key, STATUS_COMMANDS[command], resolved(), config));
        const items = selected.map((target, i) => db.call("setStatus", target, STATUS_COMMANDS[command], values.message, policies[i]));
        emit(items.length === 1 ? items[0] : items, items.map((item) => `${item.status} ${formatItemLine(item)}`).join("\n"));
        afterMutation(items);
        return 0;
      }
      case "note": {
        // `tdo note 3 text...`; without a leading id, pick the item and use every word as the note.
        const ref = args.length && isRef(args[0]!) ? args[0] : undefined;
        const text = (ref ? args.slice(1) : args).join(" ").trim() || values.message?.trim();
        if (!text) throw new UsageError("tdo note needs text: tdo note <id> <text...>");
        const target = one(ref ? [ref] : []);
        const item = db.call("addNote", target, text);
        emit(item, `noted ${formatItemLine(item, { color })}`);
        afterMutation([item]);
        return 0;
      }
      case "merge": {
        if (args.length < 2) throw new UsageError("tdo merge needs a keeper and at least one duplicate: tdo merge <keeper> <dup...>");
        const [keeperRef, ...duplicateRefs] = args;
        const result = db.call("mergeItems", find(keeperRef), duplicateRefs.map(find));
        for (const warning of result.warnings) warn(`tdo: ${warning}`);
        emit(result.keeper, `merged #${result.merged.join(", #")} into ${formatItemLine(result.keeper, { color })}`);
        return 0;
      }
      case "sync": {
        if (args.length || all) throw new UsageError("usage: tdo sync [--retry] [--pull] (current project only)");
        const resolution = resolved();
        if (resolution.kind !== "ok") throw new Error(resolution.kind === "invalid" ? resolution.error : "no tracker configured");
        if (!isApproved(resolution.tracker)) throw new Error("tracker is not approved; run tdo tracker approve");
        if (values["no-sync"]) throw new UsageError("sync cannot be combined with --no-sync");
        if (values.pull) {
          if (values.retry) throw new UsageError("--retry applies to outbound delivery; run it without --pull.");
          const limit = values.limit === undefined ? 200 : Number(values.limit);
          if (!Number.isSafeInteger(limit) || limit <= 0) throw new UsageError("--limit must be a positive whole number.");
          const result = pullProject(db, project().key, resolution.tracker, { env: io.env, limit, labels: !values["no-labels"], dryRun: !!values["dry-run"] });
          emit(result, formatPull(result, resolution.tracker.provider));
          return result.errors ? 1 : 0;
        }
        const results = syncProject(db, project().key, resolution.tracker, { warn, env: io.env, retry: values.retry });
        emit(results, formatSync(results));
        return results.some((row) => row.error) ? 1 : 0;
      }
      case "push":
        return pushCommand(db, { targets, find, args, values, json, emit, warn, io, tracker: tracker(), projectKey: project().key });
      case "rm": {
        if (values.purge) {
          if (!args.length) {
            const scope = all ? undefined : project().key;
            const entries = db.call("listTrash", scope);
            if (!entries.length) {
              emit({ purged: 0 }, "trash is already empty.");
              return 0;
            }
            const ask = io.confirm ?? ttyConfirm;
            if (ask && ask(`permanently delete ${entries.length} trashed item${entries.length === 1 ? "" : "s"}${all ? " from every project" : ` in ${project().key}`}?`) === false) throw new Cancelled();
            const purged = db.call("purgeTrash", scope);
            emit({ purged }, `purged ${purged} item${purged === 1 ? "" : "s"} from the trash.`);
            return 0;
          }
          const purged = args.map((ref) => db.call("purgeItem", findTrashed(ref)));
          emit(purged.length === 1 ? purged[0] : purged, purged.map((entry) => `purged #${entry.id} ${entry.title}`).join("\n"));
          return 0;
        }
        const item = deleteWithWarning(db, one(), warn);
        emit(item, `trashed #${item.id} ${item.title} (restore with tdo restore ${item.id})`);
        return 0;
      }
      case "trash": {
        if (args.length) throw new UsageError("usage: tdo trash [-a]");
        const entries = db.call("listTrash", all ? undefined : project().key);
        emit(entries, entries.length ? entries.map((entry) => formatTrashLine(entry, { showProject: all, color })).join("\n") : "(trash is empty)");
        return 0;
      }
      case "restore": {
        const restored = trashTargets().map((entry) => db.call("restoreItem", entry));
        emit(restored.length === 1 ? restored[0] : restored, restored.map((item) => `restored ${formatItemLine(item, { color })}`).join("\n"));
        return 0;
      }
      case "prune": {
        if (args.length) throw new UsageError("usage: tdo prune [--before DATE] [--project KEY] [--dry-run] [--purge] [--backup FILE]");
        const before = parseBeforeDate(values.before);
        const scope = all ? undefined : project().key;
        const candidates = db.call("prunableItems", before, scope);
        const backupText = JSON.stringify(candidates, null, 2);
        const backupPath = values.backup ? path.resolve(cwd, values.backup) : undefined;
        // Write or print the backup before anything is removed, so a failed write leaves the backlog intact.
        if (backupPath) fs.writeFileSync(backupPath, `${backupText}\n`);
        else if (!json && candidates.length) io.out(backupText);
        const result = values["dry-run"]
          ? { before, project: scope ?? null, dryRun: true, purge: !!values.purge, matched: candidates.length, pruned: 0, items: candidates }
          : db.call("pruneItems", { before, project: scope, purge: !!values.purge, dryRun: false });
        const where = scope ?? "all projects";
        const summary = result.matched === 0
          ? `nothing to prune before ${before} in ${where}.`
          : `${result.dryRun ? (result.purge ? "would permanently delete" : "would prune") : (result.purge ? "permanently deleted" : "pruned")} ${result.matched} item${result.matched === 1 ? "" : "s"} closed before ${before} in ${where}${result.purge ? "" : " (restore with tdo restore)"}.`;
        if (json) emit({ ...result, backup: backupPath ?? null }, summary);
        else io.out(`${summary}${backupPath ? `\nbackup: ${backupPath}` : ""}`);
        return 0;
      }
      case "mv": {
        if (args.length !== 1) throw new UsageError("usage: tdo mv <id> --project KEY [--detach]");
        if (!values.project) throw new UsageError("tdo mv needs a destination: --project KEY");
        // --project names the destination here, so the source resolves from the checkout (or a NAME#3 ref).
        const source = resolveProject(cwd, { env: io.env, config });
        const target = db.call("findItem", requireRef(args[0]), source.key);
        const moved = db.call("moveItem", target, values.project, { detach: !!values.detach });
        for (const link of target.links) warn(`tdo: left ${link.url ?? link.destination} unchanged on ${link.destination}.`);
        emit(moved, `moved ${formatItemLine(moved, { showProject: true, color })}`);
        return 0;
      }
      case "count": {
        const resolved = project();
        const counts = db.call("countActive", resolved.key);
        emit({ project: resolved.key, ...counts }, `${resolved.key}: ${formatCounts(counts)}`);
        return 0;
      }
      case "tags": {
        if (values.rename !== undefined) {
          if (args.length !== 1) throw new UsageError("usage: tdo tags --rename OLD NEW [-a | --project KEY]");
          const result = db.call("renameTag", values.rename, args[0]!, all ? undefined : project().key);
          emit(result, `renamed #${result.from} -> #${result.to} on ${result.items} item${result.items === 1 ? "" : "s"}`);
          return 0;
        }
        if (args.length) throw new UsageError("usage: tdo tags [-a] [--rename OLD NEW]");
        const tags = db.call("listTags", values.all ? undefined : project().key);
        emit(tags, tags.length ? tags.map((row) => `${String(row.count).padStart(4)}  #${row.tag}`).join("\n") : "(no tags)");
        return 0;
      }
      case "projects": {
        const projects = db.call("listProjects");
        emit(projects, projects.length ? projects.map((row) => `${String(row.active).padStart(4)}  ${row.key}`).join("\n") : "(no projects)");
        return 0;
      }
      case "export": {
        const items = db.call("listItems", { project: values.all ? undefined : project().key, status: parseStatusFilter(values.status ?? "all"), limit: 0 });
        io.out(values.md && !json ? formatMarkdown(items).trimEnd() : JSON.stringify(items, null, 2));
        return 0;
      }
      case "import": {
        if (args.length > 1) throw new UsageError("usage: tdo import [FILE] [--update] [--dry-run] [--merge]");
        if (all) throw new UsageError("tdo import writes into one project; use --project KEY instead of -a.");
        const text = readImportInput(args[0], io, cwd);
        const result = db.call("importItems", { project: project(), items: parseImport(text), update: !!values.update, dryRun: !!values["dry-run"], merge: !!values.merge });
        for (const warning of result.warnings) warn(`tdo: ${warning}`);
        emit(result, formatImportResult(result));
        return 0;
      }
      default:
        throw new UsageError(`unknown command: ${command}`);
    }
  } finally {
    db.close();
  }
}

/** Reads an import payload from FILE, or stdin (`-` or no file). */
function readImportInput(file: string | undefined, io: Io, cwd: string): string {
  if (!file || file === "-") {
    if (io.stdin) return io.stdin();
    // isatty, not process.stdin.isTTY: touching the stdin stream makes a piped fd nonblocking, so the read below would fail with EAGAIN.
    if (isatty(0)) throw new UsageError("tdo import needs a file, or pipe the export in and pass -");
    return fs.readFileSync(0, "utf8");
  }
  const resolved = path.resolve(cwd, file);
  try {
    return fs.readFileSync(resolved, "utf8");
  } catch (error) {
    throw new Error(`cannot read ${file}: ${(error as Error).message}`);
  }
}

function formatImportResult(result: ImportResult): string {
  const counts = (["open", "doing", "done", "dropped"] as const).filter((status) => result.imported[status]).map((status) => `${result.imported[status]} ${status}`).join(", ");
  const added = Object.values(result.imported).reduce((sum, count) => sum + count, 0);
  const parts = [`${result.dryRun ? "would import" : "imported"} ${added}${counts ? ` (${counts})` : ""}`];
  if (result.updated) parts.push(`${result.dryRun ? "would update" : "updated"} ${result.updated}`);
  if (result.skipped) parts.push(`skipped ${result.skipped} already present`);
  return parts.join("; ");
}

function deleteWithWarning(store: Store, key: Item, warn: (text: string) => void): Item {
  const item = store.call("deleteItem", key);
  for (const link of item.links) if (link.url) warn(`tdo: ${link.url} was left unchanged on ${link.destination}.`);
  return item;
}

/** Asks on the controlling terminal; undefined when there's no terminal to ask on. */
function ttyConfirm(question: string): boolean | undefined {
  if (!process.stdin.isTTY) return undefined;
  return /^y(es)?$/i.test(askTty(`${question} [y/N] `).trim());
}

function describeTracker(tracker: EffectiveTracker): string[] {
  const from = (key: keyof EffectiveTracker["sources"]) => (tracker.sources[key] === "user" ? "  (your config)" : tracker.sources[key] === "global" ? "  (your global default)" : "");
  return [
    ...(tracker.options ? [`options:     ${JSON.stringify(tracker.options)}${from("options")}`] : []),
    `provider:    ${tracker.provider}${from("provider")}`,
    `destination: ${tracker.destination}${from("repo")}`,
    `mode:        ${tracker.mode}${from("mode")}`,
    `tag:         #${tracker.tag}${from("tag")}`,
    `labels:      ${tracker.labels.length ? tracker.labels.join(", ") : "(none)"}${from("labels")}`,
    `closeOnDone: ${tracker.closeOnDone}${from("closeOnDone")}`,
  ];
}

const APPROVAL_TEXT: Record<EffectiveTracker["approval"], string> = {
  approved: "approved",
  unapproved: "not approved; run `tdo tracker approve`",
  changed: "changed since you approved it; run `tdo tracker approve` to review",
  "user-only": "defined in your config (no approval needed)",
};

/** Shows the effective tracker and asks to approve it; writes the approval on yes. */
function approve(tracker: EffectiveTracker, projectKey: string, options: { io: Io; warn: (text: string) => void; yes: boolean; env: NodeJS.ProcessEnv }): boolean {
  if (tracker.approval === "user-only" || tracker.approval === "approved") return true;
  if (!options.yes) {
    const ask = options.io.confirm ?? ttyConfirm;
    options.warn([`${projectKey}: .tdo/config.json wants to file issues with ${tracker.command ? `your ${tracker.provider} provider` : "your gh credentials"}:`, ...describeTracker(tracker).map((line) => `  ${line}`)].join("\n"));
    const answer = ask("Approve?");
    if (answer === undefined) throw new UsageError("no terminal to confirm on; review with `tdo tracker status` and run `tdo tracker approve --yes`.");
    if (!answer) return false;
  }
  saveApproval(projectKey, tracker.hash, options.env);
  tracker.approval = "approved";
  return true;
}

type TrackerCommandContext = { io: Io; json: boolean; emit: (data: unknown, text: string) => void; warn: (text: string) => void; project: Project; tracker: TrackerResolution; yes: boolean; dbPath: string };

function trackerCommand(args: string[], ctx: TrackerCommandContext): number {
  const [sub = "status", ...rest] = args;
  if (rest.length) throw new UsageError(`unexpected argument: ${rest[0]}`);
  const { tracker } = ctx;
  if (sub === "status") {
    if (tracker.kind !== "ok") {
      const text = tracker.kind === "none" ? tracker.reason ?? "no tracker configured (add a \"tracker\" block to .tdo/config.json or your config)" : tracker.kind === "disabled" ? "tracker disabled in your config" : `invalid tracker config: ${tracker.error}`;
      ctx.emit({ project: ctx.project.key, tracker: tracker.kind, ...(tracker.kind === "invalid" ? { error: tracker.error } : {}) }, `${ctx.project.key}: ${text}`);
      return tracker.kind === "invalid" ? 1 : 0;
    }
    const config = tracker.tracker;
    const health = trackerFor(config, config.destination, ctx.io.env).check();
    let links: Record<string, number[]> | undefined;
    let linksError: string | undefined;
    let sync: ReturnType<typeof summarizeLinks> | undefined;
    const store = createStore(ctx.dbPath, { env: ctx.io.env });
    try {
      links = store.call("countLinks", ctx.project.key);
      sync = summarizeLinks(store.call("listLinkedItems", ctx.project.key), config);
    } catch (error) { linksError = (error as Error).message; } finally { store.close(); }
    ctx.emit({ project: ctx.project.key, tracker: { ...config }, [config.command ? "health" : "gh"]: health.ok ? "ok" : health.message, links: links ?? null, sync: sync ?? null, ...(linksError ? { linksError } : {}) }, [
      `${ctx.project.key}: ${config.provider} issues in ${config.destination}`,
      ...describeTracker(config).map((line) => `  ${line}`),
      `approval:    ${APPROVAL_TEXT[config.approval]}`,
      `${(config.command ? "health:" : "gh:").padEnd(13)}${health.ok ? "ok" : health.message}`,
      ...(sync ? formatSyncSummary(sync) : []),
      ...(links ? Object.entries(links).map(([state, ids]) => `${`${state}:`.padEnd(13)}${ids.map((id) => `#${id}`).join(" ")}`) : [`links:       unavailable (${linksError})`]),
    ].join("\n"));
    return 0;
  }
  if (tracker.kind === "invalid") throw new Error(`invalid tracker config: ${tracker.error}`);
  if (tracker.kind !== "ok") throw new Error(`${ctx.project.key}: ${(tracker.kind === "none" && tracker.reason) || "no tracker configured"}.`);
  const config = tracker.tracker;
  if (sub === "approve") {
    if (config.approval === "user-only") throw new Error("this tracker is defined in your own config; there's nothing to approve.");
    const approved = approve(config, ctx.project.key, { io: ctx.io, warn: ctx.warn, yes: ctx.yes, env: ctx.io.env });
    if (!approved) throw new Cancelled();
    ctx.emit({ project: ctx.project.key, approved: true, hash: config.hash }, `approved: ${config.provider} issues in ${config.destination} for ${ctx.project.key}.`);
    return 0;
  }
  if (sub === "revoke") {
    if (config.approval === "user-only") throw new Error("this tracker is defined in your config; remove it or set \"tracker\": false.");
    saveApproval(ctx.project.key, undefined, ctx.io.env);
    ctx.emit({ project: ctx.project.key, approved: false }, `revoked tracker approval for ${ctx.project.key}.`);
    return 0;
  }
  throw new UsageError("usage: tdo tracker [status|approve|revoke] [--yes]");
}

type PushContext = {
  targets: () => Item[];
  find: (ref: string) => Item;
  args: string[];
  values: { attach?: string; force?: boolean; detach?: boolean; yes?: boolean; "no-sync"?: boolean };
  json: boolean;
  emit: (data: unknown, text: string) => void;
  warn: (text: string) => void;
  io: Io;
  tracker: TrackerResolution;
  projectKey: string;
};

function pushCommand(db: Store, ctx: PushContext): number {
  const { values } = ctx;
  if ([values.attach !== undefined, values.force, values.detach].filter(Boolean).length > 1) throw new UsageError("--attach, --force, and --detach can't be combined.");
  const provider = ctx.tracker.kind === "ok" ? ctx.tracker.tracker.provider : "github";
  if (values.detach) {
    const results = ctx.targets().map((item) => {
      const link = db.call("detachLink", item, provider);
      return { id: item.id, detached: !!link, url: link?.url ?? undefined };
    });
    ctx.emit(results, results.map((row) => (row.detached ? `#${row.id}: detached${row.url ? ` (left ${row.url} as is)` : ""}` : `#${row.id}: no link`)).join("\n"));
    return 0;
  }
  if (ctx.tracker.kind === "invalid") throw new Error(`invalid tracker config: ${ctx.tracker.error}`);
  if (ctx.tracker.kind !== "ok") throw new Error(`${ctx.projectKey}: ${(ctx.tracker.kind === "none" && ctx.tracker.reason) || 'no tracker configured; add a "tracker" block to .tdo/config.json or your config'}.`);
  const config = ctx.tracker.tracker;
  if (!isApproved(config)) {
    if (config.approval === "changed") ctx.warn("tdo: tracker config changed since you approved it.");
    if (!approve(config, ctx.projectKey, { io: ctx.io, warn: ctx.warn, yes: false, env: ctx.io.env })) throw new Cancelled();
  }
  db.call("expireStaleClaims", ctx.projectKey);
  if (values.attach !== undefined) {
    if (ctx.args.length !== 1) throw new UsageError("--attach takes exactly one item id.");
    const item = ctx.find(ctx.args[0]!);
    if (item.project !== ctx.projectKey) throw new Error(`#${item.id} belongs to ${item.project}; run tdo push from that project.`);
    const parsed = trackerFor(config, config.destination, ctx.io.env).parseIssueUrl(values.attach);
    if (!parsed) throw new UsageError(`not an issue URL: ${values.attach}`);
    const destination = item.links.find((link) => link.provider === provider)?.destination ?? config.destination;
    if (parsed.destination !== destination) throw new Error(`#${item.id} files to ${destination}; ${values.attach} is in ${parsed.destination}.`);
    const link = db.call("attachLink", item, provider, destination, parsed.id, values.attach.trim());
    ctx.emit([{ id: item.id, state: link.state, url: link.url, ok: true }], `#${item.id}: attached ${link.url}`);
    return 0;
  }
  const results: PushResult[] = [];
  for (const item of ctx.targets()) {
    // This project's tracker config only applies to this project's items.
    if (item.project !== ctx.projectKey) {
      results.push({ id: item.id, state: "skipped", error: `${item.project}#${item.id}: run tdo push from that project.`, ok: false });
      continue;
    }
    // Re-read so the link reflects stale-claim expiry and concurrent pushes.
    try {
      results.push(pushItem(db, db.call("findItem", `${item.project}#${item.id}`, ctx.projectKey), config, { force: values.force, noSync: values["no-sync"], env: ctx.io.env, warn: ctx.warn }));
    } catch (error) {
      results.push({ id: item.id, state: "skipped", error: `#${item.id}: ${(error as Error).message}`, ok: false });
    }
  }
  ctx.emit(results, results.map((row) => (row.ok ? `#${row.id}: ${row.url}` : row.error ?? `#${row.id}: ${row.state}`)).join("\n"));
  return results.every((row) => row.ok) ? 0 : 1;
}

type BrowseState = { all: boolean; status: StatusFilter };

function readState(file: string): BrowseState {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<BrowseState>;
  return { all: !!parsed.all, status: parseStatusFilter(parsed.status) };
}

function writeState(file: string, state: BrowseState): void {
  fs.writeFileSync(file, JSON.stringify(state));
}

/** The current project first, then the rest by key. */
function byProjectFirst(a: Item, b: Item, current: string): number {
  return Number(b.project === current) - Number(a.project === current) || a.project.localeCompare(b.project);
}

/**
 * Browser key bindings: [key, label, fzf action]. `$T` is the tdo invocation, `$S` the state file,
 * `$F` keeps the cursor on the focused item through the reload (when fzf supports it).
 */
export const BROWSE_KEYS: [string, string, string][] = [
  ["enter", "view", "execute($T show {1} | ${PAGER:-less -R})"],
  ["ctrl-e", "edit", "execute($T edit {1})+reload($T _fzf feed $S)"],
  ["ctrl-s", "start", "execute-silent($T start {+1})+reload($T _fzf feed $S)"],
  ["ctrl-d", "done", "execute-silent($T done {+1})+reload($T _fzf feed $S)"],
  ["ctrl-x", "drop", "execute-silent($T drop {+1})+reload($T _fzf feed $S)"],
  ["ctrl-r", "reopen", "execute-silent($T reopen {+1})+reload($T _fzf feed $S)"],
  ["alt-up", "prio+", "$Fexecute-silent($T _fzf raise $S {+1})+reload($T _fzf feed $S)"],
  ["alt-down", "prio-", "$Fexecute-silent($T _fzf lower $S {+1})+reload($T _fzf feed $S)"],
  ["alt-d", "delete", "execute($T _fzf delete $S {+1})+reload($T _fzf feed $S)"],
  ["alt-n", "add query", "execute-silent($T add {q})+clear-query+reload($T _fzf feed $S)"],
  ["ctrl-a", "all projects", "execute-silent($T _fzf toggle-all $S)+reload($T _fzf feed $S)+transform-header($T _fzf header $S)"],
  ["ctrl-t", "closed", "execute-silent($T _fzf toggle-closed $S)+reload($T _fzf feed $S)+transform-header($T _fzf header $S)"],
];

function browseHeader(state: BrowseState, current: string): string {
  const scope = state.all ? "all projects" : current;
  const shown = state.status === "active" ? "open" : "open + closed";
  const keys = BROWSE_KEYS.map(([key, label]) => `${key} ${label}`);
  return [`tdo · ${scope} · ${shown} · tab marks several · esc quit`, keys.slice(0, 6).join(" · "), keys.slice(6, 9).join(" · "), keys.slice(9).join(" · ")].join("\n");
}

/** fzf 0.71 added --id-nth, which lets track-current find the focused item again after a reload. */
const FOLLOW_FZF = [0, 71];

/** The installed fzf's [major, minor], or undefined when it can't be read. */
function fzfVersion(env: NodeJS.ProcessEnv): number[] | undefined {
  const match = /^(\d+)\.(\d+)/.exec(spawnSync("fzf", ["--version"], { env, encoding: "utf8" }).stdout ?? "");
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

export function canFollow(version: number[] | undefined): boolean {
  if (!version) return false;
  const [major = 0, minor = 0] = version;
  return major > FOLLOW_FZF[0]! || (major === FOLLOW_FZF[0] && minor >= FOLLOW_FZF[1]!);
}

export function browseArgs(tdo: string, stateFile: string, header: string, floating = false, follow = false): string[] {
  const expand = (action: string) => action.replaceAll("$T", tdo).replaceAll("$S", shellQuote(stateFile)).replaceAll("$F", follow ? "track-current+" : "");
  return [
    "--ansi", "--multi", "--delimiter=\t", "--with-nth=2..", "--no-sort", "--layout=reverse", floating ? "--height=100%" : "--height=90%",
    // Field 1 is the item ref, so a tracked item is found again after a reload re-sorts the list.
    ...(follow ? ["--id-nth=1"] : []),
    "--prompt=tdo> ", `--header=${header}`, "--header-first",
    `--preview=${tdo} show {1}`, "--preview-window=right,50%,wrap",
    `--bind=start:reload(${expand("$T _fzf feed $S")})`,
    ...CURSOR_BINDS,
    ...BROWSE_KEYS.map(([key, , action]) => `--bind=${key}:${expand(action)}`),
  ];
}

/** The interactive browser: fzf over the backlog, with bindings for every action. */
function browse(io: Io, options: { all: boolean; status: StatusFilter; project?: string; cwd?: string; db: string }): number {
  const runFzf = io.runFzf ?? (onPath("fzf", io.env) ? (fzfArgs: string[], env: NodeJS.ProcessEnv) => spawnSync("fzf", fzfArgs, { stdio: ["ignore", "inherit", "inherit"], env }).status ?? 1 : undefined);
  if (!runFzf) throw new UsageError("the browser needs fzf on PATH; use `tdo ls` to list.");
  const follow = canFollow(io.fzfVersion ? io.fzfVersion() : fzfVersion(io.env));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-browse-"));
  const stateFile = path.join(dir, "state.json");
  try {
    const state: BrowseState = { all: options.all, status: options.status };
    writeState(stateFile, state);
    // Subcommands inherit the browser's project selection.
    const tdo = [process.execPath, ...process.execArgv, process.argv[1] ?? "tdo", "--db", options.db, ...(options.project ? ["--project", options.project] : []), ...(options.cwd ? ["-C", options.cwd] : [])].map(shellQuote).join(" ");
    const current = options.project ?? resolveProject(options.cwd ?? io.cwd, { env: io.env }).key;
    const env: NodeJS.ProcessEnv = { ...io.env, FORCE_COLOR: "1", FZF_DEFAULT_OPTS: [io.env.FZF_DEFAULT_OPTS, io.env.TDO_FZF_OPTS].filter(Boolean).join(" ") };
    delete env.NO_COLOR;
    const status = runFzf(browseArgs(tdo, stateFile, browseHeader(state, current), io.env.TDO_FLOATING_BROWSER === "1", follow), env);
    // 1 = no match, 130 = esc: both are a normal exit from the browser.
    return status === 1 || status === 130 ? 0 : status;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Prompts on the controlling terminal; returns "" when there is none. */
function askTty(question: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync("/dev/tty", "r+");
    fs.writeSync(fd, question);
    const buffer = Buffer.alloc(256);
    let answer = "";
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      answer += buffer.toString("utf8", 0, read);
      if (answer.includes("\n")) break;
    }
    return answer.split("\n")[0] ?? "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Raised when an interactive pick or edit is cancelled; exits quietly with 130 like fzf. */
class Cancelled extends Error {}

export async function main(): Promise<void> {
  try {
    if (process.argv[2] === "internal-rpc") {
      if (process.argv.length !== 3) throw new UsageError("internal-rpc accepts no arguments.");
      await serveRpc();
      return;
    }
    // isatty, not process.stdin.isTTY: touching the stdin stream makes a piped fd nonblocking, which breaks reading an import payload from stdin.
    const tty = isatty(0) && isatty(1);
    process.exitCode = run(process.argv.slice(2), { out: (text) => console.log(text), cwd: process.cwd(), env: process.env, color: useColor(process.env, process.stdout.isTTY), interactive: tty && onPath("fzf", process.env), tty });
  } catch (error) {
    if (error instanceof Cancelled) {
      process.exitCode = 130;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`tdo: ${message}`);
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) console.error("run `tdo help` for usage.");
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}

if (import.meta.main) main();
