import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const { run } = await import("../src/cli.ts");
const core = await import("../src/core.ts");
const SCRIPT = new URL("../src/cli.ts", import.meta.url).pathname;
const PROJECT = "github.com/example/widgets";

function harness(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-cli-"));
  const env = { TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, XDG_CONFIG_HOME: path.join(dir, "config") };
  const tdo = (...argv) => {
    const out = [];
    const err = [];
    const code = run(argv, { out: (text) => out.push(text), err: (text) => err.push(text), cwd: dir, env, ...extra });
    return { code, out: out.join("\n"), err: err.join("\n"), json: () => JSON.parse(out.join("\n")) };
  };
  tdo.dir = dir;
  tdo.env = env;
  return tdo;
}

test("a flag the command does not use is a usage error before anything changes", () => {
  const tdo = harness();
  tdo("add", "keep");
  tdo("add", "other");
  for (const [argv, message] of [
    [["count", "-a"], /^tdo count does not accept -a\/--all\.$/],
    [["merge", "1", "2", "--dry-run"], /^tdo merge does not accept --dry-run\.$/],
    [["done", "1", "-p", "high", "--purge"], /^tdo done does not accept -p\/--priority, --purge\.$/],
    [["add", "nope", "--title", "x"], /^tdo add does not accept --title\.$/],
    [["sync", "--dry-run"], /^tdo sync without --pull does not accept --dry-run\.$/],
    [["tracker", "status", "--yes"], /^tdo tracker status does not accept -y\/--yes\.$/],
    [["help", "--bogus"], /Unknown option '--bogus'/],
  ]) assert.throws(() => tdo(...argv), { message }, argv.join(" "));
  assert.deepEqual(tdo("ls", "--json").json().map((item) => [item.title, item.status]), [["keep", "open"], ["other", "open"]]);
  // Global flags, including the --no-* safety flags, are accepted everywhere.
  assert.equal(tdo("count", "--json", "--no-sync", "--no-float", "-C", tdo.dir, "--db", tdo.env.TDO_DB, "--project", PROJECT).code, 0);
});

test("unknown and unused flags both exit 2 from the entry point", () => {
  const { env } = harness();
  for (const flag of ["--bogus", "--purge"]) {
    const result = spawnSync(process.execPath, [SCRIPT, "count", flag], { env: { ...process.env, ...env }, encoding: "utf8" });
    assert.equal(result.status, 2, flag);
    assert.match(result.stderr, /run `tdo help` for usage/);
  }
});

test("add, list, edit, close, and export round-trip", () => {
  const tdo = harness();
  const added = tdo("add", "fix", "flaky", "test", "!high", "#ci", "-t", "tests", "-f", "src/a.ts:3", "--json").json();
  assert.equal(added.title, "fix flaky test");
  assert.equal(added.priority, "high");
  assert.deepEqual(added.tags, ["ci", "tests"]);
  assert.equal(added.source, "cli");

  tdo("add", "rename helpers", "-p", "low");
  assert.match(tdo("ls").out, /#1 {2}high {4}fix flaky test {2}#ci #tests {2}@ src\/a\.ts:3\n#2 {2}low/);
  assert.deepEqual(tdo("ls", "-t", "ci", "--json").json().map((item) => item.id), [1]);
  assert.deepEqual(tdo("ls", "-p", "high", "--json").json().map((item) => item.id), [1]);

  const edited = tdo("edit", "2", "-p", "urgent", "-t", "+cleanup,-nope", "--json").json();
  assert.equal(edited.priority, "urgent");
  assert.deepEqual(edited.tags, ["cleanup"]);

  assert.match(tdo("done", "#1", "-m", "added retries").out, /^done #1/);
  assert.deepEqual(tdo("ls", "--json").json().map((item) => item.id), [2]);
  assert.deepEqual(tdo("ls", "-s", "all", "--json").json().map((item) => item.id), [2, 1]);
  assert.match(tdo("show", "1").out, /notes:\n {2}\d{4}-\d{2}-\d{2} done {4}added retries/);
  assert.equal(tdo("count").out, `${PROJECT}: 1 open (1 urgent)`);
  assert.equal(tdo("project").out, PROJECT);
  assert.match(tdo("export", "--md").out, /- \[x\] #1 fix flaky test/);
  assert.equal(tdo("export").json().length, 2);
  assert.match(tdo("projects").out, /1 {2}github\.com\/example\/widgets/);
  assert.match(tdo("ls", "-a").out, /^widgets  github\.com\/example\/widgets · 1 item, 1!\n  #2  urgent  rename helpers/);
  assert.equal(tdo("add", "from an agent", "--source", "claude", "--json").json().source, "claude");
});

test("log prints an item's history newest first, and show includes recent events", () => {
  const tdo = harness();
  tdo("add", "history item", "!high");
  tdo("edit", "1", "--title", "renamed history item", "-p", "urgent");
  tdo("start", "1");
  tdo("done", "1", "-m", "shipped it");

  const log = tdo("log", "1").out.split("\n");
  assert.equal(log[0], "#1 renamed history item");
  assert.match(log[1], /^ {2}\d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}status {4}doing -> done {2}shipped it$/);
  assert.match(log[2], /status {4}open -> doing$/);
  assert.match(log[3], /priority {2}high -> urgent$/);
  assert.match(log[4], /title\s+history item -> renamed history item$/);
  assert.match(log[5], /priority {2}set high$/);
  assert.match(log[6], /created\s+created \(open\)$/);

  const events = tdo("log", "1", "--json").json();
  assert.deepEqual(events.map((event) => event.kind), ["status", "status", "priority", "title", "priority", "created"]);
  assert.equal(events[0].note, "shipped it");

  const shown = tdo("show", "1", "--json").json();
  assert.equal(shown.events.length, 5, "show keeps the five most recent events");
  assert.equal(shown.events[0].kind, "status");
  assert.match(tdo("show", "1").out, /history:\n {2}\d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}status {4}doing -> done {2}shipped it\n/);
});

test("edit removes tags with ~tag and handles -t=… without creating '=' tags", () => {
  const tdo = harness();
  tdo("add", "tagged", "-t", "foo,bar");
  assert.deepEqual(tdo("edit", "1", "-t", "~foo", "--json").json().tags, ["bar"]);
  assert.deepEqual(tdo("edit", "1", "-t", "+foo,~bar", "--json").json().tags, ["foo"]);
  assert.deepEqual(tdo("edit", "1", "--tags=-foo", "--json").json().tags, []);
  tdo("edit", "1", "-t", "foo");
  assert.deepEqual(tdo("edit", "1", "-t=-foo", "--json").json().tags, []);
  assert.deepEqual(tdo("edit", "1", "-t=baz", "--json").json().tags, ["baz"]);
  assert.deepEqual(tdo("add", "eq", "-t=qux", "--json").json().tags, ["qux"]);
});

test("edit applies priority and tag changes to several ids", () => {
  const tdo = harness();
  tdo("add", "one");
  tdo("add", "two", "-p", "low", "-t", "old");
  tdo("add", "three", "-t", "old,keep");
  const edited = tdo("edit", "1", "2", "3", "-p", "high", "-t", "+new,~old", "--json").json();
  assert.ok(Array.isArray(edited));
  assert.deepEqual(edited.map((item) => item.id), [1, 2, 3]);
  assert.deepEqual(edited.map((item) => item.priority), ["high", "high", "high"]);
  assert.deepEqual(edited.map((item) => item.tags), [["new"], ["new"], ["keep", "new"]]);
  const text = tdo("edit", "1", "2", "-t", "extra").out;
  assert.equal(text.split("\n").length, 2);
  assert.match(text, /^updated #1/);
  assert.match(text, /\nupdated #2/);
});

test("edit with several ids only accepts priority and tag changes", () => {
  const tdo = harness();
  tdo("add", "one");
  tdo("add", "two");
  assert.throws(() => tdo("edit", "1", "2", "--title", "nope"), /only supports -p\/--priority and -t\/--tags.*--title/);
  assert.throws(() => tdo("edit", "1", "2", "-b", "nope"), /only supports -p\/--priority and -t\/--tags.*-b\/--body/);
  assert.throws(() => tdo("edit", "1", "2", "-f", "src/a.ts"), /only supports -p\/--priority and -t\/--tags.*-f\/--file/);
  assert.throws(() => tdo("edit", "1", "2"), /needs -p\/--priority or -t\/--tags/);
  assert.deepEqual(tdo("ls", "--json").json().map((item) => item.title), ["one", "two"]);
});
test("tags --rename renames in scope and keeps the listing without it", () => {
  const tdo = harness();
  tdo("add", "one", "-t", "old");
  tdo("add", "two", "-t", "old,new");
  tdo("add", "other", "-t", "old", "--project", "github.com/example/gadgets");
  assert.equal(tdo("tags").out, "   2  #old\n   1  #new");

  assert.deepEqual(tdo("tags", "--rename", "OLD", "New", "--json").json(), { from: "old", to: "new", items: 2 });
  assert.equal(tdo("tags").out, "   2  #new");
  assert.deepEqual(tdo("show", "2", "--json").json().tags, ["new"], "merged without duplicates");

  assert.deepEqual(tdo("tags", "--rename", "old", "fresh", "--project", "github.com/example/gadgets", "--json").json(), { from: "old", to: "fresh", items: 1 });
  assert.equal(tdo("tags", "--rename", "old", "fresh", "-a").out, "renamed #old -> #fresh on 0 items");
  assert.throws(() => tdo("tags", "--rename", "old"), /usage: tdo tags --rename OLD NEW/);
  assert.throws(() => tdo("tags", "stray"), /usage: tdo tags/);
});

test("ids are per project; other projects are reached by name or key", () => {
  const tdo = harness();
  tdo("add", "here one");
  const other = tdo("add", "there one", "--project", "github.com/example/gadgets", "--json").json();
  assert.equal(other.id, 1);
  assert.match(other.projectId, /^[0-9a-f-]{36}$/);
  assert.notEqual(other.projectId, tdo("show", "1", "--json").json().projectId);
  assert.equal(tdo("show", "1", "--json").json().title, "here one");
  assert.equal(tdo("show", "gadgets#1", "--json").json().title, "there one");
  assert.equal(tdo("done", "1", "--project", "github.com/example/gadgets", "--json").json().status, "done");
  assert.equal(tdo("show", "1", "--json").json().status, "open");
});

test("rm trashes items, trash lists them, restore brings one back, and --purge empties it", () => {
  const tdo = harness();
  tdo("add", "keep me !high #ci", "-b", "why it matters");
  tdo("note", "1", "a note worth keeping");
  tdo("rm", "1");
  assert.deepEqual(tdo("ls", "-s", "all", "--json").json(), []);
  const trashed = tdo("trash", "--json").json();
  assert.equal(trashed.length, 1);
  assert.equal(trashed[0].id, 1);
  assert.equal(trashed[0].title, "keep me");
  assert.deepEqual(trashed[0].tags, ["ci"]);
  assert.deepEqual(trashed[0].notes.map((note) => note.body), ["a note worth keeping"]);
  assert.ok(trashed[0].deletedAt);
  assert.match(tdo("trash").out, /#1 {2}high {4}keep me {2}#ci.*\(deleted /);
  assert.match(tdo("show", "1").out, /trashed: .*tdo restore 1/);

  const restored = tdo("restore", "1", "--json").json();
  assert.equal(restored.title, "keep me");
  assert.deepEqual(restored.tags, ["ci"]);
  assert.deepEqual(restored.notes.map((note) => note.body), ["a note worth keeping"]);
  assert.deepEqual(tdo("trash", "--json").json(), []);

  tdo("rm", "1");
  assert.match(tdo("rm", "--purge", "1").out, /purged #1 keep me/);
  assert.deepEqual(tdo("trash", "--json").json(), []);

  tdo("add", "second");
  tdo("add", "third");
  tdo("rm", "2");
  tdo("rm", "3");
  assert.equal(tdo("trash", "--json").json().length, 2);
  assert.deepEqual(tdo("rm", "--purge", "--json").json(), { purged: 2 });
  assert.deepEqual(tdo("trash", "--json").json(), []);
  assert.equal(tdo("rm", "--purge").out, "trash is already empty.");
});

test("restore brings back every id given and prints one line each", () => {
  const tdo = harness();
  tdo("add", "first");
  tdo("add", "second");
  tdo("rm", "1");
  tdo("rm", "2");
  assert.match(tdo("restore", "1", "2").out, /restored #1 {2}normal {2}first\nrestored #2 {2}normal {2}second/);
  assert.deepEqual(tdo("trash", "--json").json(), []);
  assert.deepEqual(tdo("ls", "--json").json().map((item) => item.id), [1, 2]);
});

test("prune backs up old closed items before archiving them and never touches open ones", () => {
  const tdo = harness();
  tdo("add", "old done");
  tdo("done", "1");
  tdo("add", "old dropped");
  tdo("drop", "2");
  tdo("add", "still open");

  const preview = tdo("prune", "--before", "2999-01-01", "--dry-run", "--json").json();
  assert.equal(preview.matched, 2);
  assert.equal(preview.pruned, 0);
  assert.equal(preview.dryRun, true);
  assert.deepEqual(tdo("trash", "--json").json(), [], "a dry run removes nothing");

  const result = tdo("prune", "--before", "2999-01-01", "--json").json();
  assert.equal(result.matched, 2);
  assert.equal(result.pruned, 2);
  assert.equal(result.backup, null);
  assert.deepEqual(result.items.map((item) => item.title).sort(), ["old done", "old dropped"]);
  assert.deepEqual(tdo("ls", "--json").json().map((item) => item.id), [3]);
  assert.equal(tdo("trash", "--json").json().length, 2);
  assert.equal(tdo("prune", "--before", "2999-01-01", "--json").json().matched, 0);
});

test("prune writes a JSON backup file before removing and reports counts", () => {
  const tdo = harness();
  tdo("add", "keep me !high #ci");
  tdo("note", "1", "a note worth keeping");
  tdo("done", "1");
  const backup = path.join(tdo.dir, "prune-backup.json");
  const out = tdo("prune", "--before", "2999-01-01", "--backup", backup).out;
  assert.match(out, /pruned 1 item closed before .* \(restore with tdo restore\)\./);
  assert.match(out, new RegExp(`backup: ${backup.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const saved = JSON.parse(fs.readFileSync(backup, "utf8"));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, "keep me");
  assert.deepEqual(saved[0].notes.map((note) => note.body), ["a note worth keeping"]);
  assert.equal(tdo("trash", "--json").json()[0].title, "keep me");
});

test("prune prints its JSON backup to stdout when no file is given", () => {
  const tdo = harness();
  tdo("add", "printed backup");
  tdo("done", "1");
  const out = tdo("prune", "--before", "2999-01-01").out;
  assert.match(out, /"title": "printed backup"/);
  assert.match(out, /pruned 1 item closed before/);
});

test("prune --purge deletes permanently and --before accepts relative spans", () => {
  const tdo = harness();
  tdo("add", "gone for good");
  tdo("done", "1");
  assert.equal(tdo("prune", "--before", "30d", "--json").json().matched, 0, "an item closed now is newer than a 30-day cutoff");
  const result = tdo("prune", "--before", "2999-01-01", "--purge", "--json").json();
  assert.equal(result.pruned, 1);
  assert.equal(result.purge, true);
  assert.deepEqual(tdo("trash", "--json").json(), []);
  assert.deepEqual(tdo("ls", "-s", "all", "--json").json(), []);
});

test("show rejects a second id even when the first item is trashed", () => {
  const tdo = harness();
  tdo("add", "first");
  tdo("add", "second");
  tdo("rm", "1");
  assert.match(tdo("show", "1").out, /trashed: .*tdo restore 1/);
  assert.throws(() => tdo("show", "1", "2"), /tdo show takes one item/);
});

test("restore picks from the trash when the id is left out", () => {
  let offered;
  const tdo = harness({ pick: (lines) => { offered = lines; return [lines[0].split("\t")[0]]; } });
  tdo("add", "first");
  tdo("add", "second");
  tdo("rm", "2");
  assert.match(tdo("restore").out, /restored #2 {2}normal {2}second/);
  assert.equal(offered.length, 1);
  assert.match(offered[0], /^github\.com\/example\/widgets#2\t/);
  assert.match(tdo("show", "2").out, /^#2 second/);
});

test("migrate previews and upgrades a v1 database", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-mig-"));
  const dbPath = path.join(dir, "tdo.db");
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(dbPath);
  raw.exec(`CREATE TABLE projects (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, display_name TEXT, created_at TEXT NOT NULL);
    CREATE TABLE items (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT, priority INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'open', file_ref TEXT, source TEXT, session_id TEXT, host TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT);
    CREATE TABLE tags (item_id INTEGER NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (item_id, tag));
    INSERT INTO projects VALUES (1, 'a', 'a', 'x'), (2, 'b', 'b', 'x');
    INSERT INTO items (id, project_id, title, created_at, updated_at) VALUES (1, 1, 'first', 'x', 'x'), (2, 2, 'other', 'x', 'x'), (3, 1, 'second', 'x', 'x');
    PRAGMA user_version = 1;`);
  raw.close();
  const env = { TDO_DB: dbPath, TDO_PROJECT: "a", XDG_CONFIG_HOME: path.join(dir, "config") };
  const tdo = (...argv) => { const out = []; run(argv, { out: (text) => out.push(text), cwd: dir, env }); return out.join("\n"); };

  const dry = tdo("migrate", "--dry-run");
  assert.match(dry, /would upgrade schema v1 -> v7/);
  assert.match(dry, /b {2}#2 -> #1 {2}other/);
  assert.match(dry, /a {2}#3 -> #2 {2}second/);
  assert.doesNotMatch(dry, /#1 -> #1/);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes("backup")), [], "dry run writes nothing");

  const done = tdo("migrate");
  assert.match(done, /upgraded schema v1 -> v7/);
  assert.match(done, /backup: .*tdo\.db\.v1-backup-/);
  assert.match(tdo("show", "2"), /^#2 second/);
  assert.match(tdo("migrate"), /already at schema v7/);
});

test("ls -a groups by project, most urgent first, capped per project", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-cli-"));
  const env = { TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, XDG_CONFIG_HOME: path.join(dir, "config") };
  const tdo = (...argv) => { const out = []; run(argv, { out: (text) => out.push(text), cwd: dir, env }); return out.join("\n"); };
  for (const title of ["a !low", "b", "c !high", "d", "e", "f", "g"]) tdo("add", title);
  tdo("add", "only one !urgent", "--project", "github.com/example/gadgets");

  const grouped = tdo("ls", "-a");
  assert.equal(grouped.split("\n\n")[0].split("\n")[0], "gadgets  github.com/example/gadgets · 1 item, 1!", "most urgent project first");
  const widgets = grouped.split("\n\n")[1].split("\n");
  assert.equal(widgets[0], "widgets  github.com/example/widgets · 7 items, 1!");
  assert.deepEqual(widgets.slice(1, 3), ["  #3  high    c", "  #2  normal  b"]);
  assert.equal(widgets.length, 1 + 5 + 1, "header, 5 items, and a more line");
  assert.equal(widgets.at(-1), "  … 2 more (tdo ls --project github.com/example/widgets -n 0)");

  assert.equal(tdo("ls", "-a", "-n", "2").split("\n\n")[1].split("\n").length, 1 + 2 + 1);
  assert.doesNotMatch(tdo("ls", "-a", "-n", "0"), /more/);
  assert.equal(JSON.parse(tdo("ls", "-a", "-n", "2", "--json")).length, 3);

  fs.mkdirSync(path.join(dir, "config", "tdo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "tdo", "config.json"), JSON.stringify({ perProject: 1 }));
  assert.match(tdo("ls", "-a"), /… 6 more/);
  // In one project, -n is still a plain limit.
  assert.equal(tdo("ls", "-n", "2").split("\n").length, 3, "two items and a truncation notice");
});

test("list limits disclose actual truncation without changing JSON output", () => {
  const tdo = harness({ color: true });
  tdo("add", "first !high #ci");
  tdo("add", "second #ci");
  tdo("add", "third #ci");
  tdo("add", "closed #ci");
  tdo("done", "4");
  tdo("add", "unrelated", "--project", "other/project");
  const limited = tdo("ls", "-n", "2");
  assert.equal(limited.out.split("\n").length, 3);
  assert.match(limited.out, /\x1b\[2m… more items .*use -n 0/);
  assert.equal(limited.err, "");
  const json = tdo("ls", "--limit=2", "--json");
  assert.deepEqual(json.json().map((item) => item.title), ["first", "second"]);
  assert.match(json.err, /more items/);
  assert.doesNotMatch(json.out, /…|\x1b/);
  for (const args of [["-n", "3"], ["-n", "0"], ["-n", "1", "-q", "first"], ["-n", "1", "-p", "high"], ["-n", "1", "-s", "done"], ["-n", "1", "-t", "absent"]]) {
    const result = tdo("ls", ...args, "--json");
    assert.equal(result.err, "", `no false truncation notice for ${args.join(" ")}`);
  }
  assert.equal(tdo("ls", "-n", "0", "--json").json().length, 3);
  const grouped = tdo("ls", "-a", "-n", "2", "--json");
  assert.deepEqual(grouped.json().map((item) => item.project).sort(), [PROJECT, PROJECT, "other/project"].sort());
  assert.match(grouped.err, /more items/);
  assert.equal(tdo("ls", "-a", "-n", "0", "--json").err, "");
  assert.throws(() => tdo("ls", "--limit=9007199254740992"), /non-negative integer/);
});

test("ls --sort reorders by key and --reverse flips it, leaving the default alone", () => {
  const tdo = harness();
  tdo("add", "low one", "-p", "low");
  tdo("add", "urgent one", "-p", "urgent");
  tdo("add", "normal one", "-p", "normal");
  tdo("start", "3");
  tdo("done", "1");
  const ids = (...args) => tdo("ls", ...args, "--json").json().map((item) => item.id);
  const timestamps = (field, ...args) => tdo("ls", "-s", "all", ...args, "--json").json().map((item) => item[field]);
  const ascending = (values) => values.every((value, i) => i === 0 || values[i - 1] <= value);
  const descending = (values) => values.every((value, i) => i === 0 || values[i - 1] >= value);

  assert.deepEqual(ids(), [3, 2], "default order is unchanged");
  assert.deepEqual(ids("--sort", "priority"), [2, 3]);
  assert.deepEqual(ids("--sort", "priority", "--reverse"), [3, 2]);
  assert.deepEqual(ids("-s", "all"), [3, 2, 1]);
  assert.deepEqual(ids("--reverse"), [2, 3], "--reverse alone inverts the default order, not priority order");
  assert.deepEqual(ids("--reverse", "-s", "all"), [1, 2, 3], "--reverse alone inverts the default order for every status");
  assert.deepEqual(ids("--reverse", "-n", "1"), [2], "the cap keeps the first row of the inverted order");
  assert.deepEqual(ids("--sort", "id"), [2, 3]);
  assert.deepEqual(ids("--sort", "id", "-s", "all"), [1, 2, 3]);
  assert.deepEqual(ids("--sort", "id", "--reverse", "-s", "all"), [3, 2, 1]);
  assert.deepEqual(ids("--sort", "status", "-s", "all"), [3, 2, 1]);
  assert.deepEqual(ids("--sort", "status", "--reverse", "-s", "all"), [1, 2, 3]);
  assert.ok(ascending(timestamps("createdAt", "--sort", "created")));
  assert.ok(descending(timestamps("createdAt", "--sort", "created", "--reverse")));
  assert.ok(ascending(timestamps("updatedAt", "--sort", "updated")));
  assert.ok(descending(timestamps("updatedAt", "--sort", "updated", "--reverse")));
  assert.throws(() => tdo("ls", "--sort", "nope"), /--sort must be one of: priority, created, updated, status, id/);
});

test("ls --sort applies before the row limit and within -a groups", () => {
  const tdo = harness();
  for (const title of ["a", "b", "c"]) tdo("add", title);
  const limited = tdo("ls", "--sort", "id", "--reverse", "-n", "2", "--json");
  assert.deepEqual(limited.json().map((item) => item.id), [3, 2], "the cap keeps the first rows of the requested order");
  assert.match(limited.err, /more items/);
  assert.equal(tdo("ls", "--sort", "id", "--reverse", "-n", "2").out.split("\n").length, 3, "two items and a truncation notice");
  assert.match(tdo("ls", "-a", "--sort", "id", "--reverse").out, /#3[\s\S]*#2[\s\S]*#1/);
  assert.deepEqual(tdo("ls", "-a", "--sort", "id", "--reverse", "--json").json().map((item) => item.id), [3, 2, 1]);
  assert.deepEqual(tdo("ls", "-a", "--sort", "id", "--reverse", "-n", "2", "--json").json().map((item) => item.id), [3, 2]);
});

test("ls -a --sort orders project groups by the sorted first item", () => {
  const tdo = harness();
  tdo("add", "widgets one");
  tdo("add", "widgets two");
  tdo("add", "gadgets urgent !urgent", "--project", "github.com/example/gadgets");
  assert.match(tdo("ls", "-a", "--sort", "priority").out, /^gadgets[\s\S]*widgets/, "most urgent project group first");
  assert.match(tdo("ls", "-a", "--sort", "priority", "--reverse").out, /^widgets[\s\S]*gadgets/, "--reverse flips the group order too");
  assert.deepEqual(tdo("ls", "-a", "--reverse", "--json").json().map((item) => item.id), [2, 1, 1], "--reverse alone inverts each group's default order");
});

test("unlimited lists, exports, and browser candidates include rows beyond 5000", (t) => {
  let picked = 0;
  const tdo = harness({ pick: (lines) => { picked = lines.length; return [lines.at(-1).split("\t")[0]]; } });
  const dbPath = tdo("paths", "--json").json().db;
  t.after(() => fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }));
  const db = core.openDb(dbPath);
  try {
    for (let i = 1; i <= 5001; i++) core.addItem(db, { project: PROJECT, title: `bulk ${i}` });
    const closed = core.addItem(db, { project: PROJECT, title: "closed sentinel" });
    core.setStatus(db, closed, "done");
    core.addItem(db, { project: "other/project", title: "other sentinel" });
    assert.equal(core.listItems(db).length, 500, "core keeps its default");
    assert.equal(core.listItems(db, { limit: 5001 }).length, 5001, "positive limits are not clamped");
  } finally { db.close(); }
  const defaultList = tdo("ls", "--json");
  assert.equal(defaultList.json().length, 500);
  assert.match(defaultList.err, /more items/);
  const unlimited = tdo("ls", "-n", "0", "--json");
  assert.equal(unlimited.json().length, 5001);
  assert.equal(unlimited.err, "");
  assert.equal(tdo("ls", "-n", "5001", "--json").err, "");
  assert.equal(tdo("ls", "-n", "5001", "--json").json().length, 5001);
  assert.equal(tdo("ls", "-a", "-n", "0", "--json").json().length, 5002);
  assert.match(tdo("ls", "-a", "-n", "1").out, /5001 items[\s\S]*… 5000 more/);
  const exported = tdo("export").json();
  assert.equal(exported.length, 5002);
  assert.ok(exported.some((item) => item.title === "closed sentinel"));
  assert.ok(exported.some((item) => item.title === "bulk 5001"));
  assert.equal(tdo("export", "-a").json().length, 5003);
  const markdown = tdo("export", "--md").out;
  assert.equal(markdown.match(/^- \[/gm).length, 5002);
  assert.match(markdown, /- \[x\] #5002 closed sentinel/);
  assert.equal(tdo("pick").out, "5001");
  assert.equal(picked, 5001);
  const state = path.join(path.dirname(dbPath), "state.json");
  fs.writeFileSync(state, JSON.stringify({ all: true, status: "all" }));
  const feed = tdo("_fzf", "feed", state).out;
  assert.equal(feed.split("\n").length, 5003);
  assert.match(feed, /bulk 5001/);
  assert.match(feed, /other sentinel/);
});

test("JSON truncation diagnostics go to real stderr, not stdout", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-limit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, TDO_CONFIG: path.join(dir, "config.json") };
  const db = core.openDb(env.TDO_DB);
  try { for (let i = 0; i < 3; i++) core.addItem(db, { project: PROJECT, title: `item ${i}` }); } finally { db.close(); }
  for (const all of [[], ["-a"]]) {
    const limited = spawnSync(process.execPath, [SCRIPT, "ls", ...all, "-n", "2", "--json"], { env, encoding: "utf8" });
    assert.equal(limited.status, 0, limited.stderr);
    assert.equal(JSON.parse(limited.stdout).length, 2);
    assert.match(limited.stderr, /more items/);
    const full = spawnSync(process.execPath, [SCRIPT, "ls", ...all, "-n", "0", "--json"], { env, encoding: "utf8" });
    assert.equal(full.status, 0, full.stderr);
    assert.equal(JSON.parse(full.stdout).length, 3);
    assert.equal(full.stderr, "");
  }
});

test("colors are opt-in and follow NO_COLOR / FORCE_COLOR", async () => {
  const { useColor } = await import("../src/cli.ts");
  assert.equal(useColor({}, true), true);
  assert.equal(useColor({}, false), false);
  assert.equal(useColor({ NO_COLOR: "1" }, true), false);
  assert.equal(useColor({ NO_COLOR: "" }, true), true);
  assert.equal(useColor({ FORCE_COLOR: "1" }, false), true);
  assert.equal(useColor({ FORCE_COLOR: "", NO_COLOR: "1" }, false), true);
  assert.equal(useColor({ FORCE_COLOR: "0" }, true), false);
  assert.equal(useColor({ FORCE_COLOR: "false" }, true), false);
  const tdo = harness({ color: true });
  tdo("add", "loud !urgent");
  assert.match(tdo("ls").out, /\x1b\[1m#1\x1b\[22m {2}\x1b\[31m\x1b\[1murgent|\x1b\[1m\x1b\[31murgent/);
  assert.doesNotMatch(tdo("ls", "--json").out, /\x1b/);
});

test("commands pick with fzf when the id is left out", () => {
  const picks = [];
  let answer = [];
  const tdo = harness({ pick: (lines, options) => { picks.push({ lines, options }); return answer; } });
  tdo("add", "first");
  tdo("add", "second !high");
  tdo("add", "elsewhere", "--project", "github.com/example/gadgets");

  answer = [`${PROJECT}#1`];
  assert.match(tdo("show").out, /^#1 first/);
  assert.equal(picks.at(-1).options.multi, false);
  assert.deepEqual(picks.at(-1).lines.map((line) => line.split("\t")[0]), [`${PROJECT}#2`, `${PROJECT}#1`], "this project, most urgent first");
  assert.match(picks.at(-1).options.preview, / show \{1\}$/);

  answer = [`${PROJECT}#1`, `${PROJECT}#2`];
  tdo("done");
  assert.equal(picks.at(-1).options.multi, true);
  assert.deepEqual(tdo("ls", "--json").json(), []);
  answer = [`${PROJECT}#2`];
  tdo("reopen");
  assert.deepEqual(picks.at(-1).lines.map((line) => line.split("\t")[0]), [`${PROJECT}#2`, `${PROJECT}#1`], "reopen offers closed items");

  answer = ["github.com/example/gadgets#1"];
  assert.equal(tdo("pick", "-a").out, "github.com/example/gadgets#1");
  assert.equal(picks.at(-1).lines.length, 2, "all active items across projects");

  answer = [];
  assert.throws(() => tdo("show"), (error) => error.constructor.name === "Cancelled");
  assert.throws(() => harness()("show"), /needs an item id \(or install fzf/);
});

test("push recovery picker includes closed items and respects explicit status filters", () => {
  let offered;
  const tdo = harness({ pick: (lines) => { offered = lines.map((line) => line.split("\t")[0]); return []; } });
  tdo("add", "active");
  tdo("add", "closed");
  tdo("done", "2");
  // Detach works without a tracker config; cancelling stops before any mutation.
  assert.throws(() => tdo("push", "--detach"), (error) => error.constructor.name === "Cancelled");
  assert.deepEqual(offered, [`${PROJECT}#1`, `${PROJECT}#2`]);
  assert.throws(() => tdo("push", "--detach", "-s", "active"), (error) => error.constructor.name === "Cancelled");
  assert.deepEqual(offered, [`${PROJECT}#1`]);
  assert.throws(() => tdo("reopen", "-s", "active"), (error) => error.constructor.name === "Cancelled");
  assert.deepEqual(offered, [`${PROJECT}#1`]);
});

test("edit without flags round-trips title and body through the editor", () => {
  let seen;
  let reply = "renamed\n\nwhy it matters\n";
  const tdo = harness({ edit: (text) => { seen = text; return reply; } });
  tdo("add", "original", "-b", "old body");
  assert.match(tdo("edit", "1").out, /^updated #1 {2}normal {2}renamed/);
  assert.equal(seen, "original\n\nold body");
  assert.equal(tdo("show", "1", "--json").json().body, "why it matters");
  assert.match(tdo("edit", "1").out, /^unchanged/);
  reply = "\n";
  assert.throws(() => tdo("edit", "1"), /title must not be empty/);
  reply = undefined;
  assert.throws(() => tdo("edit", "1"), (error) => error.constructor.name === "Cancelled");
  const plain = harness();
  plain("add", "no editor here");
  assert.throws(() => plain("edit", "1"), /needs flags such as --title/);
});

test("plain tdo opens the fzf browser with action bindings", () => {
  const calls = [];
  const tdo = harness({ interactive: true, runFzf: (args, env) => { calls.push({ args, env }); return 130; } });
  tdo("add", "first");
  assert.equal(tdo().code, 0, "esc exits cleanly");
  const { args, env } = calls[0];
  const binds = args.filter((arg) => arg.startsWith("--bind=")).map((arg) => arg.slice(7).split(":")[0]);
  assert.deepEqual(binds, ["start", "ctrl-n", "ctrl-p", "enter", "ctrl-e", "ctrl-s", "ctrl-d", "ctrl-x", "ctrl-r", "alt-up", "alt-down", "alt-d", "alt-n", "ctrl-a", "ctrl-t"]);
  assert.ok(args.includes("--bind=ctrl-n:down") && args.includes("--bind=ctrl-p:up"));
  assert.ok(args.includes("--multi"));
  assert.match(args.find((arg) => arg.startsWith("--header=")), /tdo · github\.com\/example\/widgets · open/);
  assert.equal(env.FORCE_COLOR, "1");
  // --json and explicit commands never open the browser.
  assert.equal(tdo("--json").json().length, 1);
  assert.equal(calls.length, 1);
});

test("browser keeps the cursor on an item whose priority changes, when fzf can", () => {
  const argsFor = (version) => {
    const calls = [];
    const tdo = harness({ interactive: true, fzfVersion: () => version, runFzf: (args) => { calls.push(args); return 130; } });
    tdo();
    return calls[0];
  };
  const bind = (args, key) => args.find((arg) => arg.startsWith(`--bind=${key}:`));
  const modern = argsFor([0, 71]);
  assert.ok(modern.includes("--id-nth=1"), "items are identified by their ref across reloads");
  assert.match(bind(modern, "alt-up"), /^--bind=alt-up:track-current\+execute-silent\(.* _fzf raise /);
  assert.match(bind(modern, "alt-down"), /^--bind=alt-down:track-current\+execute-silent\(.* _fzf lower /);
  assert.doesNotMatch(bind(modern, "ctrl-d"), /track-current/, "a closed item leaves the list, so there is nothing to follow");
  for (const old of [[0, 70], undefined]) {
    const args = argsFor(old);
    assert.ok(!args.includes("--id-nth=1"));
    assert.ok(!args.some((arg) => arg.includes("track-current")), "older fzf reloads as before");
  }
});

test("browser helpers feed items, toggle scope, and change priority", () => {
  const tdo = harness();
  tdo("add", "here !high");
  tdo("add", "low one !low");
  tdo("add", "there", "--project", "github.com/example/gadgets");
  tdo("done", "2");
  const state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tdo-state-")), "state.json");
  fs.writeFileSync(state, JSON.stringify({ all: false, status: "active" }));
  const refs = () => tdo("_fzf", "feed", state).out.split("\n").filter(Boolean).map((line) => line.split("\t")[0]);
  assert.deepEqual(refs(), [`${PROJECT}#1`]);
  tdo("_fzf", "toggle-closed", state);
  assert.deepEqual(refs(), [`${PROJECT}#1`, `${PROJECT}#2`]);
  tdo("_fzf", "toggle-all", state);
  assert.deepEqual(refs(), [`${PROJECT}#1`, `${PROJECT}#2`, "github.com/example/gadgets#1"], "current project first");
  assert.match(tdo("_fzf", "header", state).out, /^tdo · all projects · open \+ closed/);
  tdo("_fzf", "raise", state, `${PROJECT}#1`, "github.com/example/gadgets#1");
  assert.equal(tdo("show", "1", "--json").json().priority, "urgent");
  assert.equal(tdo("show", "gadgets#1", "--json").json().priority, "high");
  tdo("_fzf", "raise", state, `${PROJECT}#1`);
  assert.equal(tdo("show", "1", "--json").json().priority, "urgent", "clamped at urgent");
  tdo("_fzf", "lower", state, `${PROJECT}#2`);
  assert.equal(tdo("show", "2", "--json").json().priority, "low", "clamped at low");
});

test("paths reports the database and config locations", () => {
  const tdo = harness();
  const paths = tdo("paths", "--json").json();
  assert.match(paths.db, /tdo\.db$/);
  assert.match(paths.config, /config[\\/]tdo[\\/]config\.json$/);
  assert.equal(paths.configExists, false);
});

test("add and edit read the body from stdin with -b -", () => {
  const piped = "first line\nsecond line\n";
  const tdo = harness({ stdinIsTTY: false, readStdin: () => piped });
  const added = tdo("add", "piped body !high #ci", "-b", "-", "--json").json();
  assert.equal(added.body, "first line\nsecond line");
  assert.equal(added.priority, "high", "quick-add parsing is unchanged");
  assert.deepEqual(added.tags, ["ci"]);
  assert.equal(tdo("add", "long flag", "--body", "-", "--json").json().body, "first line\nsecond line");
  tdo("add", "editable");
  assert.equal(tdo("edit", "3", "-b", "-", "--json").json().body, "first line\nsecond line");
  assert.equal(tdo("show", "1", "--json").json().body, "first line\nsecond line");
});

test("-b - is refused on a terminal and rejects an empty body", () => {
  const tty = harness({ stdinIsTTY: true });
  assert.throws(() => tty("add", "x", "-b", "-"), /stdin is a terminal/);
  assert.throws(() => tty("add", "x", "--body", "-"), /stdin is a terminal/);
  const empty = harness({ stdinIsTTY: false, readStdin: () => "\n" });
  assert.throws(() => empty("add", "x", "-b", "-"), /body read from stdin was empty/);
  empty("add", "keep me", "-b", "kept");
  assert.throws(() => empty("edit", "1", "-b", "-"), /body read from stdin was empty/);
  assert.equal(empty("show", "1", "--json").json().body, "kept", "nothing changed");
});
test("mv moves an item across projects and prints its new ref", () => {
  const tdo = harness();
  tdo("add", "wrong project", "-t", "ci");
  tdo("add", "stays here");
  tdo("add", "already there", "--project", "github.com/example/gadgets");

  const moved = tdo("mv", "1", "--project", "gadgets", "--json").json();
  assert.equal(moved.project, "github.com/example/gadgets");
  assert.equal(moved.id, 2, "renumbered into the destination");
  assert.deepEqual(moved.tags, ["ci"]);
  assert.throws(() => tdo("show", "1"), /No tdo item #1/);
  assert.match(tdo("show", "gadgets#2").out, /^#2 wrong project/);

  assert.match(tdo("mv", "gadgets#2", "--project", PROJECT).out, /^moved widgets#3/);
  assert.throws(() => tdo("mv", "2", "--project", PROJECT), /already in github\.com\/example\/widgets/);
  assert.throws(() => tdo("mv", "2"), /needs a destination/);
  assert.throws(() => tdo("mv", "2", "--project", "gadgets", "extra"), /usage: tdo mv/);
  assert.throws(() => tdo("mv", "99", "--project", "gadgets"), /No tdo item #99/);
});

test("mv detaches a link only with --detach and warns that the issue was left alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-mv-"));
  const env = { TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, XDG_CONFIG_HOME: path.join(dir, "config") };
  const tdo = (...argv) => {
    const out = [];
    const err = [];
    run(argv, { out: (text) => out.push(text), err: (text) => err.push(text), cwd: dir, env });
    return { out: out.join("\n"), err: err.join("\n") };
  };
  tdo("add", "linked item");
  const db = core.openDb(path.join(dir, "tdo.db"));
  try {
    core.attachLink(db, core.findItem(db, "1", PROJECT), "github", PROJECT, "42", "https://github.com/example/widgets/issues/42");
  } finally {
    db.close();
  }
  assert.throws(() => tdo("mv", "1", "--project", "gadgets"), /--detach/);
  const result = tdo("mv", "1", "--project", "gadgets", "--detach");
  assert.match(result.out, /^moved gadgets#1/);
  assert.match(result.err, /left https:\/\/github\.com\/example\/widgets\/issues\/42 unchanged on github\.com\/example\/widgets/);
});

test("invalid input raises clear errors", () => {
  const tdo = harness();
  assert.throws(() => tdo("add"), /needs a title/);
  assert.throws(() => tdo("add", "x", "-p", "meh"), /priority must be one of/);
  assert.throws(() => tdo("show", "abc"), /expected an item id/);
  assert.throws(() => tdo("done", "7"), /No tdo item #7 in/);
  assert.throws(() => tdo("show", "0"), /expected an item id/);
  assert.throws(() => tdo("frobnicate"), /unknown command/);
});

test("the script runs as a CLI with usage-error exit codes", () => {
  const env = { ...process.env, XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), "tdo-cfg-")), TDO_DB: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tdo-bin-")), "tdo.db"), TDO_PROJECT: PROJECT };
  const ok = spawnSync(process.execPath, [SCRIPT, "add", "hello"], { env, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /added #1/);
  assert.equal(ok.stderr, "");
  const bad = spawnSync(process.execPath, [SCRIPT, "nope"], { env, encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /tdo: unknown command: nope/);
  const piped = spawnSync(process.execPath, [SCRIPT, "add", "from a pipe", "-b", "-", "--json"], { env, input: "piped body\n", encoding: "utf8" });
  assert.equal(piped.status, 0, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).body, "piped body");
});

test("due dates set, edit, clear, show, and filter overdue", () => {
  const tdo = harness();
  assert.equal(tdo("add", "old", "--due", "2000-01-01", "--json").json().dueDate, "2000-01-01");
  tdo("add", "future", "--due", "2999-12-31");
  tdo("add", "no due");
  tdo("add", "overdue but closed", "--due", "2000-01-01");
  tdo("done", "4");
  assert.deepEqual(tdo("ls", "--overdue", "--json").json().map((item) => item.id), [1]);
  assert.match(tdo("ls", "--overdue").out, /due 2000-01-01/);
  assert.match(tdo("show", "1").out, /due: +2000-01-01 \(overdue\)/);
  assert.match(tdo("ls").out, /future.*due 2999-12-31/);
  assert.equal(tdo("edit", "2", "--due", "2001-02-03", "--json").json().dueDate, "2001-02-03");
  assert.equal(tdo("edit", "2", "--due", "none", "--json").json().dueDate, null);
  assert.throws(() => tdo("add", "bad", "--due", "2026-02-30"), /real calendar date/);
  assert.throws(() => tdo("edit", "1", "--due", "tomorrow"), /real calendar date/);
});

test("import restores JSON exports and Markdown checklists", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-import-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, XDG_CONFIG_HOME: path.join(dir, "config") };
  const call = (argv, extra = {}) => {
    const out = [];
    const err = [];
    const code = run(argv, { out: (text) => out.push(text), err: (text) => err.push(text), cwd: dir, env, ...extra });
    return { code, out: out.join("\n"), err: err.join("\n"), json: () => JSON.parse(out.join("\n")) };
  };
  const tdo = (...argv) => call(argv);
  const gadgets = "github.com/example/gadgets";
  const inProject = (key, status = "all") => tdo("ls", "--project", key, "-s", status, "--json").json();

  tdo("add", "first !high #ci", "-b", "why", "-f", "src/a.ts:3");
  tdo("add", "second");
  tdo("start", "2");
  tdo("add", "third");
  tdo("done", "3");
  const exported = tdo("export").out;
  assert.equal(JSON.parse(exported).length, 3);
  const backup = path.join(dir, "backup.json");
  fs.writeFileSync(backup, exported);

  // JSON export -> another project: fresh ids, mapped fields, preserved statuses.
  const imported = tdo("import", backup, "--project", gadgets, "--json").json();
  assert.deepEqual(imported.imported, { open: 1, doing: 1, done: 1, dropped: 0 });
  assert.equal(imported.updated, 0);
  assert.equal(imported.skipped, 0);
  const restored = inProject(gadgets);
  assert.deepEqual(restored.map((item) => item.id).sort(), [1, 2, 3], "ids restart in the importing project");
  const first = restored.find((item) => item.title === "first");
  assert.equal(first.priority, "high");
  assert.deepEqual(first.tags, ["ci"]);
  assert.equal(first.body, "why");
  assert.equal(first.fileRef, "src/a.ts:3");
  assert.equal(restored.find((item) => item.title === "second").status, "doing");
  assert.equal(restored.find((item) => item.title === "third").status, "done");

  // Importing again skips exact-title matches unless --update is given.
  const again = tdo("import", backup, "--project", gadgets, "--json").json();
  assert.equal(again.skipped, 3);
  assert.equal(again.imported.open, 0);
  assert.match(tdo("import", backup, "--project", gadgets).out, /^imported 0; skipped 3 already present$/);
  const rows = JSON.parse(exported);
  rows.find((row) => row.title === "first").priority = "urgent";
  rows.find((row) => row.title === "first").tags = ["updated"];
  fs.writeFileSync(backup, JSON.stringify(rows));
  const updated = tdo("import", backup, "--project", gadgets, "--update", "--json").json();
  assert.equal(updated.updated, 3);
  const firstAfter = inProject(gadgets).find((item) => item.title === "first");
  assert.equal(firstAfter.priority, "urgent");
  assert.deepEqual(firstAfter.tags, ["updated"]);

  // --update with --dry-run plans the update but writes nothing.
  const secondBefore = inProject(gadgets).find((item) => item.title === "second");
  rows.find((row) => row.title === "second").priority = "urgent";
  fs.writeFileSync(backup, JSON.stringify(rows));
  const dryUpdate = tdo("import", backup, "--project", gadgets, "--update", "--dry-run", "--json").json();
  assert.equal(dryUpdate.dryRun, true);
  assert.equal(dryUpdate.updated, 3);
  assert.equal(inProject(gadgets).find((item) => item.title === "second").priority, secondBefore.priority);

  // Markdown checklist: headings group, metadata and notes come back, [x] is done.
  const checklist = path.join(dir, "checklist.md");
  fs.writeFileSync(checklist, tdo("export", "--md").out);
  const markdown = "github.com/example/markdown";
  const md = tdo("import", checklist, "--project", markdown, "--json").json();
  assert.deepEqual(md.imported, { open: 2, doing: 0, done: 1, dropped: 0 }, "Markdown cannot keep doing");
  const fromMarkdown = inProject(markdown);
  assert.equal(fromMarkdown.length, 3, "## project headings are not items");
  assert.equal(fromMarkdown.find((item) => item.title === "second").status, "open");
  assert.equal(fromMarkdown.find((item) => item.title === "third").status, "done");
  assert.deepEqual(fromMarkdown.find((item) => item.title === "first").tags, ["ci"]);
  assert.equal(fromMarkdown.find((item) => item.title === "first").fileRef, "src/a.ts:3");

  // --dry-run plans without writing.
  const before = inProject(markdown).length;
  const dry = tdo("import", checklist, "--project", markdown, "--dry-run", "--json").json();
  assert.equal(dry.dryRun, true);
  assert.equal(dry.skipped, 3);
  assert.equal(inProject(markdown).length, before);

  // Stdin: `-` (or no file) reads the piped payload.
  const piped = call(["import", "-", "--project", "github.com/example/piped", "--json"], { stdin: () => exported }).json();
  assert.equal(piped.imported.open + piped.imported.doing + piped.imported.done, 3);

  assert.throws(() => tdo("import", path.join(dir, "missing.json")), /cannot read .*missing\.json/);
  fs.writeFileSync(path.join(dir, "bad.json"), "{nope");
  assert.throws(() => tdo("import", path.join(dir, "bad.json")), /invalid JSON/);
  assert.throws(() => tdo("import", backup, "extra"), /usage: tdo import/);
  assert.throws(() => tdo("import", backup, "-a"), /writes into one project/);
});

test("import reads a piped stdin payload", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-import-stdin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, TDO_DB: path.join(dir, "tdo.db"), TDO_PROJECT: PROJECT, XDG_CONFIG_HOME: path.join(dir, "config") };
  const payload = JSON.stringify([{ title: "piped", priority: "high", status: "doing" }]);
  const result = spawnSync(process.execPath, [SCRIPT, "import", "-", "--json"], { env, input: payload, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).imported, { open: 0, doing: 1, done: 0, dropped: 0 });
  const listed = spawnSync(process.execPath, [SCRIPT, "ls", "-s", "all", "--json"], { env, encoding: "utf8" });
  assert.equal(JSON.parse(listed.stdout)[0].title, "piped");
  assert.equal(JSON.parse(listed.stdout)[0].status, "doing");
});

test("merge folds duplicates into the keeper and prints it", () => {
  const tdo = harness();
  tdo("add", "keeper", "-t", "keep");
  tdo("add", "duplicate", "-t", "extra");
  tdo("note", "1", "on the keeper");
  tdo("note", "2", "from the duplicate");

  const merged = tdo("merge", "1", "2", "--json").json();
  assert.equal(merged.id, 1);
  assert.deepEqual(merged.tags, ["extra", "keep"]);
  assert.deepEqual(merged.notes.map((note) => note.body), ["on the keeper", "from the duplicate"]);
  assert.match(tdo("show", "2").out, /trashed:/);
  assert.match(tdo("trash").out, /duplicate/);
  assert.equal(tdo("ls", "-s", "all", "--json").json().length, 1);
  assert.throws(() => tdo("merge", "1"), /needs a keeper and at least one duplicate/);
  tdo("add", "another duplicate");
  assert.match(tdo("merge", "1", "3").out, /^merged #3 into #1/);
});

test("help is an overview, with details per command, and --version reports the package version", () => {
  const invoke = (...argv) => {
    const out = [];
    // No database or project: neither help nor the version may need one.
    assert.equal(run(argv, { out: (text) => out.push(text), cwd: process.cwd(), env: {} }), 0);
    return out.join("\n");
  };
  const overview = invoke("--help");
  assert.equal(invoke("help"), overview);
  assert.ok(overview.split("\n").every((line) => line.length <= 80));
  assert.equal(invoke("help", "add"), invoke("add", "--help"));
  assert.match(invoke("done", "-h"), /tdo start\|done\|drop\|reopen/);
  // Every command listed in the overview has its own details.
  for (const [, command] of overview.split("\noptions:")[0].matchAll(/^  ([a-z]+)/gm)) {
    assert.match(invoke("help", command), new RegExp(`\\b${command}\\b`), command);
  }
  assert.throws(() => invoke("help", "nope"), /unknown command: nope/);

  const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(invoke("--version"), `tdo ${version}`);
  assert.equal(invoke("-v"), `tdo ${version}`);
  assert.deepEqual(JSON.parse(invoke("--version", "--json")), { version });
});
