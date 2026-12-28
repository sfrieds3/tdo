/** Help text: a one-screen overview, plus the full details of each command. */
import { DEFAULT_LIST_LIMIT, DEFAULT_PER_PROJECT, PRIORITIES, STATUS_FILTERS } from "./core.ts";

const OVERVIEW = `tdo — per-project backlog for things to fix later

usage: tdo [command] [options]

Plain tdo browses items in a terminal with fzf, and otherwise lists them.

items:
  add <title...>     add an item
  ls                 list items
  show [id]          show item details
  log [id]           show item history
  edit [id]          edit an item
  start [id...]      mark as in progress
  done [id...]       mark as done
  drop [id...]       drop without completing
  reopen [id...]     reopen closed items
  note [id] <text>   add a note
  merge <keep> <dup...>
                     fold duplicates into one item
  mv <id>            move to another project
  browse             browse and act on items with fzf
  pick               pick item refs with fzf
  work               open an item in a Rex worktree tab

cleanup:
  rm [id]            move to the trash
  trash              list trashed items
  restore [id]       restore from the trash
  prune              archive old closed items

issue tracker:
  push [id...]       file items as issues
  sync               sync items with issues
  tracker            manage issue tracker approval

projects and data:
  count              summarize open items
  tags               list or rename tags
  projects           list projects
  project            show the current project key
  export             export as JSON or Markdown
  import [file]      import JSON or Markdown

setup:
  paths              show database and config paths
  db                 configure or check the database
  migrate            upgrade an older database
  completion <shell> print a shell completion script
  skill              install the agent skill

options:
  --db TARGET        one-off database override
  --project KEY      use this project instead of the current directory's
  -C DIR             resolve the project from DIR
  -a, --all          across all projects
  --json             machine-readable output
  --no-sync          don't contact the tracker
  --no-float         keep the browser inline
  -h, --help         show help
  -v, --version      show the version

A flag the command doesn't use is an error (exit 2), not ignored.

Run tdo help <command> for details, or tdo help all for everything.`;

/** Commands documented together share one entry. */
const TOPICS: [string[], string][] = [
  [["browse"], `tdo                       in a terminal with fzf: browse and act on items;
                          otherwise the same as tdo ls
tdo browse [-a] [-s all]  open the browser

browser keys:
  enter view · ctrl-e edit · ctrl-s start · ctrl-d done · ctrl-x drop · ctrl-r reopen
  alt-up/alt-down priority · alt-d delete · alt-n add the query as an item
  ctrl-a all projects · ctrl-t include closed · tab marks several · esc quit`],
  [["add"], `tdo add <title...> [-p PRIO] [-t TAGS] [-b BODY] [-f PATH[:LINE]] [--due DATE] [--source NAME]
                          (inline !high and #tag work too; -b - reads the body from stdin)

priorities: ${PRIORITIES.join(", ")} (prefixes and 0-3 accepted)`],
  [["ls"], `tdo ls [-a] [-s STATUS] [-t TAGS] [-p PRIO] [-q TEXT] [-n N] [--linked] [--awaiting]
                          [--sort KEY] [--reverse] [--overdue]
                          N items (default ${DEFAULT_LIST_LIMIT}; 0 = all, no row cap)
                          --sort: priority, created, updated, status, id
                          --reverse inverts --sort, or the default listing order without it
                          -a groups by project, N items each (default ${DEFAULT_PER_PROJECT}; 0 = all)
                          ↗gh#42 filed as an issue, ↗… in progress, ↗! needs attention
                          --overdue: active items due before today
                          truncated results show a notice (stderr with --json)

statuses: ${STATUS_FILTERS.join(", ")} (default: active = open + doing)`],
  [["show"], `tdo show [id]             ids are per project: 3 or #3 here, NAME#3 or KEY#3 elsewhere;
                          a filed item also answers to gh#45 or its issue URL (PROVIDER:ID elsewhere)`],
  [["log"], `tdo log [id]              an item's history (status, priority and title changes), newest first`],
  [["edit"], `tdo edit [id] [--title T] [-p PRIO] [-t +tag,~tag] [-b BODY] [-f REF] [--due DATE]
                          ~tag removes a tag (quote a leading ~: -t '~tag')
                          --due takes YYYY-MM-DD or none to clear it
                          no flags: edit title and body in $EDITOR; -b - reads stdin`],
  [["start", "done", "drop", "reopen"], `tdo start|done|drop|reopen [id...] [-m NOTE]`],
  [["note"], `tdo note [id] <text...>   add a note without changing status`],
  [["merge"], `tdo merge <keeper> <dup...>
                          fold duplicates into the keeper: move their notes, tags, and
                          GitHub link (only when the keeper has none), then delete them`],
  [["rm"], `tdo rm [id] [--purge]     move an item to the trash (recover it with tdo restore);
                          --purge permanently deletes it, or with no id empties
                          this project's trash (-a: every project)`],
  [["trash"], `tdo trash [-a]            list trashed items`],
  [["restore"], `tdo restore [id]          put a trashed item back`],
  [["mv"], `tdo mv <id> --project KEY [--detach]
                          move an item to another project; --detach drops its issue link`],
  [["prune"], `tdo prune [--before DATE] [--project KEY] [--dry-run] [--purge] [--backup FILE]
                          archive done/dropped items closed before DATE
                          (default: 90 days ago; DATE is YYYY-MM-DD or e.g. 30d);
                          prints a JSON backup, then moves them to the trash
                          (--purge: delete permanently). Never touches open items.`],
  [["push"], `tdo push [id...] [--attach URL | --force | --detach]
                          file items as GitHub issues (see tdo tracker)`],
  [["sync"], `tdo sync [--retry]        drain saved tracker operations for this project
tdo sync --pull [-n N] [--no-labels] [--dry-run]
                          import open issues and pull closed/title/body changes
                          from GitHub into this project (see tdo tracker)`],
  [["tracker"], `tdo tracker [status|approve|revoke] [--yes]
                          issue tracker config from .tdo/config.json and your approval`],
  [["pick"], `tdo pick [-a] [-s STATUS] print the refs of items picked with fzf
                          (any command above picks with fzf when the id is left out)`],
  [["work"], `tdo work                  pick active work in Rex and open it in a new worktree tab
tdo work setup            print the line to add to Rex's init.lua, then run rex config reload`],
  [["count"], `tdo count                 open-item summary for the current project`],
  [["tags"], `tdo tags [-a]             tag counts for active items
tdo tags --rename OLD NEW [-a]
                          rename a tag on every item that carries it`],
  [["projects"], `tdo projects              all projects with active counts`],
  [["project"], `tdo project               show the resolved project key`],
  [["paths"], `tdo paths                 show the database and config file locations`],
  [["completion"], `tdo completion <shell>    print a completion script for zsh, bash, or fish`],
  [["skill"], `tdo skill [--all | --claude | --pi | --agents] [--local | --global] [--overwrite]
                          install the agent skill (default: --agents --global)

skill options:
  --claude        Claude Code skills directory
  --pi            Pi skills directory
  --agents        shared Agent Skills directory (default)
  --local         install at the Git repository root (honors -C DIR)
  -g, --global    install user-wide (default); cannot combine with --local
  --overwrite     replace existing skills at the selected destinations (including directory contents)`],
  [["db"], `tdo db use <target>        validate and save a local path or ssh:// URI
tdo db check               check connection and schema`],
  [["migrate"], `tdo migrate [--dry-run]   upgrade an older database (backs it up first) and print id changes`],
  [["export"], `tdo export [-a] [--md]    dump all matching items as JSON (default) or Markdown; no row cap`],
  [["import"], `tdo import [FILE] [--update] [--dry-run] [--merge]
                          load tdo export JSON or a Markdown checklist (stdin with -)
                          into this project; existing titles are skipped unless --update`],
];

/** Settings shared by every command; shown by `tdo help all`. */
const REFERENCE = `priorities: ${PRIORITIES.join(", ")} (prefixes and 0-3 accepted)
statuses:   ${STATUS_FILTERS.join(", ")} (ls default: active = open + doing)
files:      database $XDG_DATA_HOME/tdo/tdo.db (default ~/.local/share/tdo/tdo.db)
            config   $XDG_CONFIG_HOME/tdo/config.json (optional; keys: db, aliases, perProject, floating, worktree, issueIds, tracker, providers, projects)
            repo     .tdo/config.json at the repo root (optional; keys: project, tracker)
env:        TDO_DB, TDO_CONFIG, TDO_PROJECT, TDO_SOURCE (who is adding: cli, claude, codex, ...),
            TDO_FZF_OPTS (extra fzf flags), NO_COLOR / FORCE_COLOR`;

/** The overview, one command's details, or everything for `all`; undefined for an unknown topic. */
export function helpText(topic?: string): string | undefined {
  if (topic === undefined || topic === "help") return OVERVIEW;
  if (topic === "all") return [OVERVIEW, ...TOPICS.map(([, body]) => body), REFERENCE].join("\n\n");
  return TOPICS.find(([names]) => names.includes(topic))?.[1];
}
