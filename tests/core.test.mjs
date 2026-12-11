import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const tdo = await import("../src/core.ts");

const NO_CONFIG = { aliases: {} };

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tdo-test-"));
}

function git(cwd, ...args) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

test("normalizeRemote maps ssh, scp, and https remotes to host/owner/repo", () => {
  assert.equal(tdo.normalizeRemote("git@github.com:example/widgets.git"), "github.com/example/widgets");
  assert.equal(tdo.normalizeRemote("https://GitHub.com/example/widgets"), "github.com/example/widgets");
  assert.equal(tdo.normalizeRemote("https://user:token@github.com/example/widgets.git/"), "github.com/example/widgets");
  assert.equal(tdo.normalizeRemote("ssh://git@gitlab.example.com:2222/group/sub/widgets.git"), "gitlab.example.com/group/sub/widgets");
  assert.equal(tdo.normalizeRemote("example-host:~/repos/widgets.git"), "example-host/repos/widgets");
  assert.equal(tdo.normalizeRemote("https://github.com/example/my.dotfiles.git"), "github.com/example/my.dotfiles");
  assert.equal(tdo.normalizeRemote("/srv/git/widgets.git"), undefined);
  assert.equal(tdo.normalizeRemote("file:///srv/git/widgets.git"), undefined);
  assert.equal(tdo.normalizeRemote(""), undefined);
});

for (const resolve of [tdo.resolveProject, tdo.resolveProjectAsync]) {
test(`${resolve.name} prefers env, repo config, override file, remote, then home-relative path`, async (t) => {
  const home = tempDir();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, "code", "widgets");
  fs.mkdirSync(repo, { recursive: true });
  const env = {};
  assert.equal((await resolve(repo, { env, home, config: NO_CONFIG })).key, "local:~/code/widgets");

  git(repo, "init", "-q");
  assert.equal((await resolve(repo, { env, home, config: NO_CONFIG })).key, "local:~/code/widgets");

  git(repo, "remote", "add", "upstream", "https://github.com/upstream/widgets.git");
  git(repo, "remote", "add", "origin", "git@github.com:example/widgets.git");
  const sub = path.join(repo, "src");
  fs.mkdirSync(sub);
  const project = await resolve(sub, { env, home, config: NO_CONFIG });
  assert.equal(project.key, "github.com/example/widgets");
  assert.equal(project.name, "widgets");
  assert.equal(fs.realpathSync(project.root), fs.realpathSync(repo));

  fs.writeFileSync(path.join(repo, ".tdo-project"), "example/custom\n");
  assert.equal((await resolve(sub, { env, home, config: NO_CONFIG })).key, "example/custom");

  fs.mkdirSync(path.join(repo, ".tdo"));
  const repoConfig = path.join(repo, tdo.REPO_CONFIG_FILE);
  fs.writeFileSync(repoConfig, JSON.stringify({ project: "repo/configured" }));
  assert.equal((await resolve(sub, { env, home, config: NO_CONFIG })).key, "repo/configured");
  assert.equal((await resolve(sub, { env, home, config: { aliases: { "repo/configured": "shared/backlog" } } })).key, "shared/backlog");
  fs.writeFileSync(repoConfig, JSON.stringify({ tracker: "validated by tracker commands only" }));
  assert.equal((await resolve(sub, { env, home, config: NO_CONFIG })).key, "example/custom");
  for (const forced of ["example/custom", "repo/configured"]) {
    fs.writeFileSync(repoConfig, JSON.stringify({ project: "repo/configured" }));
    const own = await resolve(sub, { env: { TDO_PROJECT: forced }, home, config: NO_CONFIG });
    assert.equal(own.key, forced);
    assert.equal(fs.realpathSync(own.root), fs.realpathSync(repo), "own-project overrides retain the checkout tracker root");
  }
  const foreign = await resolve(sub, { env: { TDO_PROJECT: "foreign/project" }, home, config: NO_CONFIG });
  assert.equal(foreign.root, undefined, "foreign-project overrides must not inherit checkout consent");
  fs.writeFileSync(repoConfig, "{ invalid");
  await assert.rejects(async () => resolve(sub, { env, home, config: NO_CONFIG }), /invalid JSON/);
  assert.equal((await resolve(sub, { env: { TDO_PROJECT: "forced" }, home, config: NO_CONFIG })).key, "forced");
  await assert.rejects(async () => resolve(sub, { env: { TDO_PROJECT: "example/custom" }, home, config: NO_CONFIG }), /invalid JSON/);
  fs.writeFileSync(repoConfig, JSON.stringify({ project: " " }));
  await assert.rejects(async () => resolve(sub, { env, home, config: NO_CONFIG }), /non-empty string/);
  fs.rmSync(repoConfig);
  fs.mkdirSync(repoConfig);
  await assert.rejects(async () => resolve(sub, { env, home, config: NO_CONFIG }), /EISDIR/);
});

test(`${resolve.name} picks origin, else the first remote alphabetically, honoring insteadOf and URL-less remotes`, async (t) => {
  const home = tempDir();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q");
  const key = async () => (await resolve(repo, { env: {}, home, config: NO_CONFIG })).key;
  git(repo, "remote", "add", "zeta", "https://example.com/z/zeta.git");
  git(repo, "remote", "add", "beta", "gh:o/beta.git");
  git(repo, "config", "remote.beta.pushurl", "https://push.example.com/other/thing.git");
  git(repo, "config", "url.https://github.com/.insteadOf", "gh:");
  assert.equal(await key(), "github.com/o/beta", "first remote alphabetically, fetch URL rewritten via insteadOf");
  git(repo, "config", "remote.alpha.fetch", "+refs/heads/*:refs/remotes/alpha/*");
  assert.equal(await key(), "local:~/repo", "a URL-less first remote falls back to the path, as before");
  git(repo, "remote", "add", "origin", "git@github.com:example/origin.git");
  assert.equal(await key(), "github.com/example/origin", "origin wins regardless of order");
});

test(`${resolve.name} reads aliases and shares a local backlog across worktrees`, async (t) => {
  const home = tempDir();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, "repo");
  const worktree = path.join(home, "worktree");
  fs.mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "initial");
  git(repo, "worktree", "add", "-qb", "test", worktree);
  const env = { TDO_CONFIG: path.join(home, "config.json") };
  const options = { env, home };
  const main = await resolve(repo, options);
  const linked = await resolve(worktree, options);
  assert.equal(main.key, "local:~/repo");
  assert.equal(linked.key, main.key);
  assert.equal(fs.realpathSync(linked.root), fs.realpathSync(worktree));
  fs.writeFileSync(env.TDO_CONFIG, JSON.stringify({ aliases: { [main.key]: "shared/backlog", forced: "shared/forced" } }));
  assert.equal((await resolve(worktree, options)).key, "shared/backlog");
  assert.equal((await resolve(repo, { ...options, env: { ...env, TDO_PROJECT: "forced" } })).key, "shared/forced");
  fs.writeFileSync(env.TDO_CONFIG, "{ nope");
  await assert.rejects(async () => resolve(repo, options), /invalid JSON/);
  fs.writeFileSync(env.TDO_CONFIG, JSON.stringify({ aliases: { bad: 1 } }));
  await assert.rejects(async () => resolve(repo, options), /"aliases" must map/);
});
}

test("priority, tag, and quick-add parsing", () => {
  assert.equal(tdo.parsePriority("HIGH"), "high");
  assert.equal(tdo.parsePriority("u"), "urgent");
  assert.equal(tdo.parsePriority(3), "low");
  assert.equal(tdo.parsePriority("bogus"), undefined);
  assert.throws(() => tdo.requirePriority("bogus"), /priority must be one of/);
  assert.deepEqual(tdo.normalizeTags(["#CI", "perf, ui", " ", "ci"]), ["ci", "perf", "ui"]);
  assert.equal(tdo.normalizeTag("=foo"), "foo");
  assert.equal(tdo.normalizeTag("="), undefined);
  assert.deepEqual(tdo.parseQuickAdd("fix flaky test !high #ci #Tests"), { title: "fix flaky test", priority: "high", tags: ["ci", "tests"] });
  assert.deepEqual(tdo.parseQuickAdd("handle issue #42 !wow"), { title: "handle issue #42 !wow", priority: undefined, tags: [] });
});

test("items can be added, listed, searched, updated, and closed", () => {
  const db = tdo.openDb(":memory:");
  const project = { key: "github.com/example/widgets", name: "widgets" };
  const a = tdo.addItem(db, { project, title: "  Fix   flaky login test ", priority: "high", tags: ["ci", "#tests"], fileRef: "src/login.ts:42", source: "user" });
  const b = tdo.addItem(db, { project, title: "Refactor config loader", body: "Too many env lookups", tags: ["cleanup"] });
  const c = tdo.addItem(db, { project, title: "Urgent crash on empty input", priority: "urgent" });
  tdo.addItem(db, { project: "github.com/example/gadgets", title: "Other project item", tags: ["ci"] });

  assert.equal(a.title, "Fix flaky login test");
  assert.deepEqual(a.tags, ["ci", "tests"]);
  assert.equal(a.fileRef, "src/login.ts:42");
  assert.equal(b.priority, "normal");

  assert.deepEqual(tdo.listItems(db, { project: project.key }).map((item) => item.id), [c.id, a.id, b.id]);
  assert.deepEqual(tdo.listItems(db, { project: project.key, tags: ["ci"] }).map((item) => item.id), [a.id]);
  assert.deepEqual(tdo.listItems(db, { tags: ["ci"] }).length, 2);
  assert.deepEqual(tdo.listItems(db, { project: project.key, minPriority: "high" }).map((item) => item.id), [c.id, a.id]);
  assert.deepEqual(tdo.listItems(db, { query: "env look" }).map((item) => item.id), [b.id]);
  assert.deepEqual(tdo.listItems(db, { query: "\"*" }), []);

  const updated = tdo.updateItem(db, b, { title: "Refactor settings loader", priority: "low", addTags: ["Perf"], removeTags: ["cleanup"] });
  assert.equal(updated.priority, "low");
  assert.deepEqual(updated.tags, ["perf"]);
  assert.deepEqual(tdo.listItems(db, { query: "settings" }).map((item) => item.id), [b.id]);
  assert.deepEqual(tdo.listItems(db, { query: "config" }), []);

  const doing = tdo.setStatus(db, b, "doing");
  assert.equal(doing.closedAt, null);
  assert.equal(tdo.listItems(db, { project: project.key })[0].id, b.id, "doing items sort first");

  const done = tdo.setStatus(db, a, "done", "fixed by retry");
  assert.ok(done.closedAt);
  assert.equal(done.body, a.body, "status notes no longer touch the body");
  assert.deepEqual(done.notes.map((note) => [note.status, note.body]), [["done", "fixed by retry"]]);
  assert.deepEqual(tdo.listItems(db, { project: project.key }).map((item) => item.id), [b.id, c.id]);
  assert.deepEqual(tdo.listItems(db, { project: project.key, status: "closed" }).map((item) => item.id), [a.id]);
  assert.equal(tdo.setStatus(db, a, "open").closedAt, null);

  const counts = tdo.countActive(db, project.key);
  assert.deepEqual(counts, { total: 3, doing: 1, urgent: 1, high: 1, normal: 0, low: 1 });
  assert.equal(tdo.formatCounts(counts), "3 open (1 urgent, 1 high)");
  assert.deepEqual(tdo.listTags(db, project.key), [{ tag: "ci", count: 1 }, { tag: "perf", count: 1 }, { tag: "tests", count: 1 }]);
  assert.deepEqual(tdo.listProjects(db).map((row) => [row.key, row.active]), [[project.key, 3], ["github.com/example/gadgets", 1]]);

  tdo.deleteItem(db, c);
  assert.equal(tdo.getItem(db, c), undefined);
  assert.deepEqual(tdo.listItems(db, { query: "crash" }), []);

  assert.throws(() => tdo.addItem(db, { project, title: "   " }), /title must not be empty/);
  assert.throws(() => tdo.setStatus(db, { projectId: a.projectId, id: 999 }, "done"), /No tdo item #999/);
});

test("renameTag renames every item, merges duplicates, and scopes by project", () => {
  const db = tdo.openDb(":memory:");
  const widgets = "github.com/example/widgets";
  const a = tdo.addItem(db, { project: widgets, title: "one", tags: ["old"] });
  const b = tdo.addItem(db, { project: widgets, title: "two", tags: ["old", "new"] });
  const c = tdo.addItem(db, { project: "github.com/example/gadgets", title: "three", tags: ["old"] });
  const d = tdo.addItem(db, { project: widgets, title: "four", tags: ["old"] });
  tdo.setStatus(db, d, "done");

  assert.deepEqual(tdo.renameTag(db, "#OLD", "New"), { from: "old", to: "new", items: 4 });
  assert.deepEqual(tdo.getItem(db, a).tags, ["new"]);
  assert.deepEqual(tdo.getItem(db, b).tags, ["new"], "merged, no duplicate rows");
  assert.deepEqual(tdo.getItem(db, c).tags, ["new"], "unscoped renames span projects");
  assert.deepEqual(tdo.getItem(db, d).tags, ["new"], "closed items rename too");
  assert.deepEqual(tdo.listTags(db, widgets), [{ tag: "new", count: 2 }]);

  tdo.addItem(db, { project: widgets, title: "five", tags: ["old"] });
  assert.deepEqual(tdo.renameTag(db, "old", "fresh", widgets), { from: "old", to: "fresh", items: 1 });
  assert.deepEqual(tdo.getItem(db, c).tags, ["new"], "project scope leaves other projects alone");
  assert.deepEqual(tdo.renameTag(db, "missing", "fresh"), { from: "missing", to: "fresh", items: 0 });
  assert.deepEqual(tdo.renameTag(db, "fresh", "#FRESH"), { from: "fresh", to: "fresh", items: 0 }, "normalizes before comparing");
  assert.throws(() => tdo.renameTag(db, " ", "x"), /old tag must not be empty/);
  assert.throws(() => tdo.renameTag(db, "x", "#"), /new tag must not be empty/);
});

test("listItems accepts zero as unlimited and rejects invalid limits", () => {
  const db = tdo.openDb(":memory:");
  try {
    for (let i = 0; i < 3; i++) tdo.addItem(db, { project: "test", title: `item ${i}` });
    assert.equal(tdo.listItems(db, { limit: 0 }).length, 3);
    assert.equal(tdo.listItems(db, { limit: 1 }).length, 1);
    for (const limit of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "0"]) {
      assert.throws(() => tdo.listItems(db, { limit }), /limit must be a non-negative safe integer/);
    }
  } finally { db.close(); }
});

test("bySort orders by key, reverses, and falls back to priority order", () => {
  const db = tdo.openDb(":memory:");
  try {
    const project = { key: "github.com/example/widgets", name: "widgets" };
    const low = tdo.addItem(db, { project, title: "low", priority: "low" });
    const urgent = tdo.addItem(db, { project, title: "urgent", priority: "urgent" });
    const doing = tdo.addItem(db, { project, title: "doing" });
    tdo.setStatus(db, doing, "doing");
    const ids = (items) => items.map((item) => item.id);
    const items = tdo.listItems(db, { limit: 0 });
    assert.deepEqual(ids([...items].sort(tdo.bySort("priority"))), [urgent.id, doing.id, low.id]);
    assert.deepEqual(ids([...items].sort(tdo.bySort("priority", true))), [low.id, doing.id, urgent.id]);
    assert.deepEqual(ids([...items].sort(tdo.bySort("status"))), [doing.id, urgent.id, low.id]);
    assert.deepEqual(ids([...items].sort(tdo.bySort("id", true))), [doing.id, urgent.id, low.id]);
    assert.equal(tdo.parseSortKey("Created"), "created");
    assert.equal(tdo.parseSortKey("nope"), undefined);
  } finally { db.close(); }
});

test("item numbers are per project and never reused", () => {
  const db = tdo.openDb(":memory:");
  const widgets = "github.com/example/widgets";
  const gadgets = "github.com/example/gadgets";
  const w1 = tdo.addItem(db, { project: widgets, title: "w1" });
  const g1 = tdo.addItem(db, { project: gadgets, title: "g1" });
  const w2 = tdo.addItem(db, { project: widgets, title: "w2" });
  assert.deepEqual([w1.id, g1.id, w2.id], [1, 1, 2]);
  assert.equal(w1.projectId, w2.projectId);
  assert.notEqual(w1.projectId, g1.projectId);
  assert.match(w1.projectId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  tdo.deleteItem(db, w2);
  assert.equal(tdo.addItem(db, { project: widgets, title: "w3" }).id, 3);

  assert.equal(tdo.findItem(db, "1", widgets).title, "w1");
  assert.equal(tdo.findItem(db, "#1", gadgets).title, "g1");
  assert.equal(tdo.findItem(db, "gadgets#1", widgets).title, "g1");
  assert.equal(tdo.findItem(db, `${gadgets}#1`, widgets).title, "g1");
  assert.throws(() => tdo.findItem(db, "2", widgets), /No tdo item #2 in github\.com\/example\/widgets/);
  assert.throws(() => tdo.findItem(db, "nope#1", widgets), /No tdo project nope/);
  assert.throws(() => tdo.findItem(db, "abc", widgets), /expected an item id/);
  assert.equal(tdo.itemRef(g1, { showProject: true }), "gadgets#1");
});

test("deleted items wait in the trash and restore with tags, notes, and links", () => {
  const db = tdo.openDb(":memory:");
  const project = "github.com/example/widgets";
  const item = tdo.addItem(db, { project, title: "Recoverable crash", body: "searchable body", priority: "high", tags: ["ci", "perf"] });
  tdo.setStatus(db, item, "done", "fixed by retry");
  tdo.attachLink(db, item, "github", "github.com/example/widgets", "42", "https://github.com/example/widgets/issues/42");
  assert.equal(tdo.listItems(db, { query: "searchable", status: "all" }).length, 1);
  assert.equal(tdo.deleteItem(db, item).title, "Recoverable crash");
  assert.equal(tdo.getItem(db, item), undefined);
  assert.equal(tdo.listItems(db, { project, status: "all" }).length, 0);
  assert.deepEqual(tdo.listItems(db, { query: "searchable", status: "all" }), [], "full-text search drops trashed items");

  const [entry] = tdo.listTrash(db, project);
  assert.equal(entry.id, item.id);
  assert.equal(entry.status, "done");
  assert.deepEqual(entry.tags, ["ci", "perf"]);
  assert.deepEqual(entry.notes.map((note) => [note.status, note.body]), [["done", "fixed by retry"]]);
  assert.deepEqual(entry.links.map((link) => [link.provider, link.externalId, link.state]), [["github", "42", "open"]]);
  assert.match(entry.deletedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(tdo.findTrash(db, "#1", project).id, item.id);
  assert.equal(tdo.findTrash(db, "widgets#1", project).id, item.id);
  assert.throws(() => tdo.findTrash(db, "2", project), /No trashed item #2/);

  assert.equal(tdo.addItem(db, { project, title: "Newer" }).id, 2, "numbers are not reused");
  const restored = tdo.restoreItem(db, item);
  assert.equal(restored.title, "Recoverable crash");
  assert.equal(restored.status, "done");
  assert.deepEqual(restored.tags, ["ci", "perf"]);
  assert.deepEqual(restored.notes.map((note) => note.body), ["fixed by retry"]);
  assert.equal(restored.links[0].externalId, "42");
  assert.deepEqual(tdo.listTrash(db, project), []);
  assert.equal(tdo.listItems(db, { query: "searchable", status: "all" }).length, 1, "restore rebuilds full-text search");
  assert.throws(() => tdo.restoreItem(db, item), /No trashed item/);
  db.close();
});

test("restore refuses when another item took the same issue while it was trashed", () => {
  const db = tdo.openDb(":memory:");
  const project = "github.com/example/widgets";
  const original = tdo.addItem(db, { project, title: "original" });
  tdo.attachLink(db, original, "github", project, "42", "https://github.com/example/widgets/issues/42");
  tdo.deleteItem(db, original);
  const replacement = tdo.addItem(db, { project, title: "replacement" });
  tdo.attachLink(db, replacement, "github", project, "42", "https://github.com/example/widgets/issues/42");
  assert.throws(() => tdo.restoreItem(db, original), /github issue 42 is already linked to github\.com\/example\/widgets#2; refusing to restore #1/);
  assert.equal(tdo.findTrash(db, "1", project).title, "original", "the failed restore leaves it in the trash");
  assert.equal(tdo.findItem(db, "gh#42", project).id, 2);
  db.close();
});

test("purging removes trashed items for good, by item or by project", () => {
  const db = tdo.openDb(":memory:");
  const widgets = "github.com/example/widgets";
  const gadgets = "github.com/example/gadgets";
  const a = tdo.addItem(db, { project: widgets, title: "a" });
  const b = tdo.addItem(db, { project: widgets, title: "b" });
  const g = tdo.addItem(db, { project: gadgets, title: "g" });
  for (const item of [a, b, g]) tdo.deleteItem(db, item);
  assert.equal(tdo.listTrash(db).length, 3);
  assert.equal(tdo.purgeItem(db, a).title, "a");
  assert.equal(tdo.listTrash(db, widgets).length, 1);
  assert.throws(() => tdo.purgeItem(db, a), /No trashed item/);
  assert.equal(tdo.purgeTrash(db, widgets), 1);
  assert.equal(tdo.listTrash(db, widgets).length, 0);
  assert.equal(tdo.listTrash(db, gadgets).length, 1);
  assert.equal(tdo.purgeTrash(db), 1);
  assert.deepEqual(tdo.listTrash(db), []);
  db.close();
});

test("parseBeforeDate accepts calendar dates, relative spans, and defaults to 90 days", () => {
  const reference = new Date("2026-05-10T12:00:00.000Z");
  assert.equal(tdo.parseBeforeDate(undefined, reference), new Date(reference.getTime() - 90 * 86400000).toISOString());
  assert.equal(tdo.parseBeforeDate("30d", reference), new Date(reference.getTime() - 30 * 86400000).toISOString());
  assert.equal(tdo.parseBeforeDate("2w", reference), new Date(reference.getTime() - 14 * 86400000).toISOString());
  assert.equal(tdo.parseBeforeDate("2026-01-02", reference), "2026-01-02T00:00:00.000Z");
  assert.throws(() => tdo.parseBeforeDate("2026-02-31", reference), /invalid date/);
  assert.throws(() => tdo.parseBeforeDate("yesterday", reference), /invalid date/);
});

test("prune archives only closed items before the cutoff", () => {
  const db = tdo.openDb(":memory:");
  const project = "github.com/example/widgets";
  const oldDone = tdo.addItem(db, { project, title: "old done", tags: ["ci"] });
  const oldDropped = tdo.addItem(db, { project, title: "old dropped" });
  const recent = tdo.addItem(db, { project, title: "recently done" });
  const open = tdo.addItem(db, { project, title: "still open" });
  const doing = tdo.addItem(db, { project, title: "in progress" });
  tdo.setStatus(db, oldDone, "done", "fixed long ago");
  tdo.setStatus(db, oldDropped, "dropped");
  tdo.setStatus(db, recent, "done");
  tdo.setStatus(db, doing, "doing");
  const cutoff = "2025-01-01T00:00:00.000Z";
  db.prepare("UPDATE items SET closed_at = ? WHERE project_id = ? AND id IN (?, ?)").run("2020-01-01T00:00:00.000Z", oldDone.projectId, oldDone.id, oldDropped.id);
  db.prepare("UPDATE items SET closed_at = ? WHERE project_id = ? AND id = ?").run("2030-01-01T00:00:00.000Z", recent.projectId, recent.id);

  const preview = tdo.pruneItems(db, { before: cutoff, project, dryRun: true });
  assert.equal(preview.matched, 2);
  assert.equal(preview.pruned, 0);
  assert.deepEqual(tdo.listTrash(db, project), []);
  assert.ok(tdo.getItem(db, oldDone));

  const result = tdo.pruneItems(db, { before: cutoff, project });
  assert.equal(result.matched, 2);
  assert.equal(result.pruned, 2);
  assert.deepEqual(result.items.map((item) => item.id).sort((a, b) => a - b), [oldDone.id, oldDropped.id].sort((a, b) => a - b));
  assert.equal(tdo.getItem(db, oldDone), undefined);
  const trashed = tdo.findTrash(db, String(oldDone.id), project);
  assert.equal(trashed.title, "old done");
  assert.deepEqual(trashed.tags, ["ci"]);
  assert.deepEqual(trashed.notes.map((note) => note.body), ["fixed long ago"]);
  assert.ok(tdo.getItem(db, recent), "a closed item newer than the cutoff stays");
  assert.ok(tdo.getItem(db, open), "open items never match");
  assert.ok(tdo.getItem(db, doing), "doing items never match");
  assert.equal(tdo.pruneItems(db, { before: cutoff, project }).matched, 0);
  db.close();
});

test("prune --purge deletes permanently instead of filling the trash", () => {
  const db = tdo.openDb(":memory:");
  const project = "github.com/example/widgets";
  const item = tdo.addItem(db, { project, title: "gone for good" });
  tdo.setStatus(db, item, "done");
  db.prepare("UPDATE items SET closed_at = ? WHERE project_id = ? AND id = ?").run("2020-01-01T00:00:00.000Z", item.projectId, item.id);
  const result = tdo.pruneItems(db, { before: "2025-01-01T00:00:00.000Z", project, purge: true });
  assert.equal(result.pruned, 1);
  assert.deepEqual(tdo.listTrash(db, project), []);
  assert.deepEqual(tdo.listItems(db, { project, status: "all", limit: 0 }), []);
  db.close();
});

test("v4 databases gain an empty trash table", () => {
  const db = tdo.openDb(":memory:");
  db.exec("DROP TABLE trash; DROP TABLE events; ALTER TABLE items DROP COLUMN due_date; PRAGMA user_version = 4;");
  assert.equal(tdo.schemaVersion(db), 4);
  const result = tdo.migrateDb(db);
  assert.deepEqual([result.from, result.to], [4, 7]);
  assert.equal(tdo.schemaVersion(db), 7);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'trash%' ORDER BY name").all().map((row) => row.name), ["trash", "trash_deleted"]);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_list(trash)").all().map((row) => [row.table, row.from, row.on_delete]), [["projects", "project_id", "CASCADE"]]);
  db.close();
});
test("moveItem renumbers into another project and carries tags, notes, and search", () => {
  const db = tdo.openDb(":memory:");
  try {
    const widgets = "github.com/example/widgets";
    const gadgets = "github.com/example/gadgets";
    tdo.addItem(db, { project: gadgets, title: "already there" });
    const item = tdo.addItem(db, { project: widgets, title: "misplaced item", body: "searchable body", tags: ["ci"], priority: "high" });
    tdo.addNote(db, item, "noteword");
    tdo.setStatus(db, item, "doing");
    const moved = tdo.moveItem(db, item, "gadgets");
    assert.equal(moved.id, 2, "takes the destination's next number");
    assert.equal(moved.project, gadgets, "a display name resolves to the full key");
    assert.equal(moved.title, "misplaced item");
    assert.equal(moved.body, "searchable body");
    assert.deepEqual(moved.tags, ["ci"]);
    assert.equal(moved.priority, "high");
    assert.equal(moved.status, "doing");
    assert.deepEqual(moved.notes.map((note) => note.body), ["noteword"]);
    assert.equal(tdo.getItem(db, item), undefined, "the old key is gone");
    assert.deepEqual(tdo.listItems(db, { query: "searchable" }).map((row) => `${row.project}#${row.id}`), [`${gadgets}#2`]);
    assert.deepEqual(tdo.listItems(db, { query: "noteword" }).map((row) => row.id), [2], "notes stay indexed under the new key");
    assert.equal(tdo.findItem(db, "gadgets#2", widgets).title, "misplaced item");

    const fresh = tdo.addItem(db, { project: widgets, title: "goes somewhere new" });
    assert.equal(tdo.moveItem(db, fresh, "brand-new").project, "brand-new", "an unknown key creates the project");

    const same = tdo.addItem(db, { project: widgets, title: "stays put" });
    assert.throws(() => tdo.moveItem(db, same, widgets), /already in github\.com\/example\/widgets/);
  } finally {
    db.close();
  }
});

test("moveItem refuses a linked item unless detaching the link", () => {
  const db = tdo.openDb(":memory:");
  try {
    const widgets = "github.com/example/widgets";
    const item = tdo.addItem(db, { project: widgets, title: "filed elsewhere" });
    tdo.attachLink(db, item, "github", widgets, "7", "https://github.com/example/widgets/issues/7");
    assert.throws(() => tdo.moveItem(db, item, "github.com/example/gadgets"), /belongs to the old repository[\s\S]*--detach/);
    assert.equal(tdo.getLink(db, item, "github")?.externalId, "7", "a refused move changes nothing");
    const moved = tdo.moveItem(db, item, "github.com/example/gadgets", { detach: true });
    assert.deepEqual(moved.links, []);
    assert.equal(tdo.getLink(db, moved, "github"), undefined);
  } finally {
    db.close();
  }
});

const V1_SQL = `CREATE TABLE projects (id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, display_name TEXT, created_at TEXT NOT NULL);
  CREATE TABLE items (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), title TEXT NOT NULL, body TEXT,
    priority INTEGER NOT NULL DEFAULT 2, status TEXT NOT NULL DEFAULT 'open', file_ref TEXT, source TEXT, session_id TEXT, host TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT);
  CREATE TABLE tags (item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (item_id, tag));
  CREATE VIRTUAL TABLE items_fts USING fts5(title, body, content='items', content_rowid='id');
  CREATE TRIGGER items_ai AFTER INSERT ON items BEGIN
    INSERT INTO items_fts(rowid, title, body) VALUES (new.id, new.title, coalesce(new.body, ''));
  END;
  INSERT INTO projects VALUES (1, 'a', 'a', 'x'), (2, 'b', 'b', 'x');
  INSERT INTO items (id, project_id, title, body, status, created_at, updated_at, closed_at) VALUES
    (1, 1, 'a1', 'searchable words', 'open', 'x', 'x', NULL), (2, 2, 'b1', NULL, 'open', 'x', 'x', NULL), (5, 1, 'a2', NULL, 'done', 'x', 'x', 'y');
  INSERT INTO tags VALUES (1, 'ci'), (5, 'perf'), (2, 'ci');
  PRAGMA user_version = 1;`;

async function v1Db() {
  const dbPath = path.join(tempDir(), "v1.db");
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(dbPath);
  raw.exec(V1_SQL);
  raw.close();
  return dbPath;
}

test("v1 databases migrate to uuid projects and per-project ids, with a backup", async () => {
  const dbPath = await v1Db();
  const preview = tdo.openDb(dbPath, { migrate: false });
  assert.equal(tdo.schemaVersion(preview), 1);
  assert.deepEqual(tdo.planMigration(preview).map((row) => [row.project, row.from, row.to]), [["a", 1, 1], ["a", 5, 2], ["b", 2, 1]]);
  const result = tdo.migrateDb(preview, dbPath);
  preview.close();
  assert.deepEqual([result.from, result.to], [1, 7]);
  assert.ok(fs.existsSync(result.backup), "backup written");
  const backup = tdo.openDb(result.backup, { migrate: false });
  assert.equal(tdo.schemaVersion(backup), 1, "backup keeps the old schema");
  backup.close();

  const db = tdo.openDb(dbPath);
  const items = tdo.listItems(db, { status: "all" });
  assert.deepEqual(items.map((item) => [item.project, item.id, item.tags.join(), item.status]).sort(), [["a", 1, "ci", "open"], ["a", 2, "perf", "done"], ["b", 1, "ci", "open"]]);
  assert.match(items[0].projectId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(tdo.listItems(db, { query: "searchable" }).map((item) => item.title), ["a1"]);
  assert.equal(tdo.addItem(db, { project: "a", title: "a3" }).id, 3);
  assert.deepEqual(tdo.migrateDb(db, dbPath).changes, [], "already current");
  db.close();
});

test("fresh and upgraded databases have identical schema objects", async (t) => {
  const upgraded = tdo.openDb(await v1Db());
  const fresh = tdo.openDb(":memory:");
  t.after(() => { upgraded.close(); fresh.close(); });
  const schema = (db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
  assert.deepEqual(schema(upgraded), schema(fresh));
  assert.deepEqual(upgraded.prepare("PRAGMA foreign_key_check").all(), []);
});

test("v6: v4 databases gain the events table and match fresh databases", async (t) => {
  const { runMigrations } = await import("../src/migrations/index.ts");
  const { SCHEMA_V2 } = await import("../src/migrations/v2.ts");
  const { migrateToV3 } = await import("../src/migrations/v3.ts");
  const { migrateToV4 } = await import("../src/migrations/v4.ts");
  const v4 = tdo.openDb(":memory:", { migrate: false });
  t.after(() => v4.close());
  runMigrations(v4, undefined, [
    { from: 0, to: 2, apply: (db) => db.exec(SCHEMA_V2) },
    { from: 2, to: 3, apply: migrateToV3 },
    { from: 3, to: 4, apply: migrateToV4 },
  ], 4);
  v4.exec(`INSERT INTO projects (id, key, created_at) VALUES ('p', 'a', 'x');
    INSERT INTO items (project_id, id, title, created_at, updated_at) VALUES ('p', 1, 't', 'x', 'x');`);
  assert.deepEqual(tdo.migrateDb(v4), { from: 4, to: 7, backup: undefined, changes: [] });
  assert.equal(tdo.schemaVersion(v4), 7);
  assert.equal(v4.prepare("SELECT count(*) AS n FROM events").get().n, 0, "no history is invented");
  const fresh = tdo.openDb(":memory:");
  t.after(() => fresh.close());
  const schema = (db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
  assert.deepEqual(schema(v4), schema(fresh));
});

test("add, edit, and status changes record a newest-first item history that cascades on delete", () => {
  const db = tdo.openDb(":memory:");
  const item = tdo.addItem(db, { project: "github.com/example/widgets", title: "Fix it", priority: "high" });
  tdo.updateItem(db, item, { title: "Fix it properly", priority: "urgent" });
  tdo.updateItem(db, item, { title: "Fix it properly", priority: "urgent", body: "body only" });
  tdo.setStatus(db, item, "doing");
  tdo.setStatus(db, item, "done", "shipped");
  tdo.setStatus(db, item, "done", "already done");
  const events = tdo.listEvents(db, item);
  assert.deepEqual(events.map((event) => [event.kind, event.from, event.to, event.note]), [
    ["status", "doing", "done", "shipped"],
    ["status", "open", "doing", null],
    ["priority", "high", "urgent", null],
    ["title", "Fix it", "Fix it properly", null],
    ["priority", null, "high", null],
    ["created", null, "open", null],
  ]);
  assert.deepEqual(tdo.listEvents(db, item, 2).map((event) => event.kind), ["status", "status"]);
  assert.match(tdo.formatEvent(events[0]), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}status {4}doing -> done {2}shipped$/);
  assert.match(tdo.formatEvent(events[4]), /priority {2}set high$/);
  const current = tdo.getItem(db, item);
  assert.match(tdo.formatEventLog(current, events.slice(0, 1)), /^#1 Fix it properly\n {2}\d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}status {4}doing -> done {2}shipped$/);
  assert.match(tdo.formatItemDetail(current, events.slice(0, 1)), /created: .*\nhistory:\n {2}\d{4}-.*status {4}doing -> done {2}shipped/);
  tdo.deleteItem(db, item);
  assert.deepEqual(tdo.listEvents(db, item), [], "history cascades with its item");
  db.close();
});

test("backups made at the same instant have unique names and valid contents", async (t) => {
  const dbPath = await v1Db();
  const db = tdo.openDb(dbPath, { migrate: false });
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  const first = tdo.backupDb(db, dbPath);
  const second = tdo.backupDb(db, dbPath);
  assert.notEqual(first, second);
  for (const name of [first, second]) {
    const copy = tdo.openDb(name, { migrate: false });
    assert.equal(tdo.schemaVersion(copy), 1);
    assert.equal(copy.prepare("SELECT count(*) AS n FROM items").get().n, 3);
    copy.close();
  }
});

test("failed v1 conversion rolls back DDL, data and user_version and keeps one backup", async (t) => {
  const dbPath = await v1Db();
  const db = tdo.openDb(dbPath, { migrate: false });
  t.after(() => db.close());
  db.exec("UPDATE items SET priority = 99 WHERE id = 5");
  const before = db.prepare("SELECT * FROM items ORDER BY id").all();
  assert.throws(() => tdo.migrateDb(db, dbPath), /CHECK constraint/);
  assert.equal(tdo.schemaVersion(db), 1);
  assert.deepEqual(db.prepare("SELECT * FROM items ORDER BY id").all(), before);
  const backups = fs.readdirSync(path.dirname(dbPath)).filter((name) => name.includes("-backup-"));
  assert.equal(backups.length, 1);
  const copy = tdo.openDb(path.join(path.dirname(dbPath), backups[0]), { migrate: false });
  assert.deepEqual(copy.prepare("SELECT * FROM items ORDER BY id").all(), before);
  copy.close();
});

test("future chains advance each step and roll the whole chain back on failure", async (t) => {
  const { runMigrations } = await import("../src/migrations/index.ts");
  const { SCHEMA_V2, migrateFromV1 } = await import("../src/migrations/v2.ts");
  const { migrateToV3 } = await import("../src/migrations/v3.ts");
  const { migrateToV5 } = await import("../src/migrations/v5.ts");
  const { migrateToV6 } = await import("../src/migrations/v6.ts");
  const fresh = tdo.openDb(":memory:", { migrate: false });
  const upgradedPath = await v1Db();
  const upgraded = tdo.openDb(upgradedPath, { migrate: false });
  t.after(() => { fresh.close(); upgraded.close(); });
  const calls = [];
  const steps = [
    { from: 0, to: 2, apply: (db) => { calls.push(tdo.schemaVersion(db)); db.exec(SCHEMA_V2); } },
    { from: 1, to: 2, apply: migrateFromV1, preview: tdo.planMigration },
    { from: 2, to: 3, apply: (db) => { calls.push(tdo.schemaVersion(db)); migrateToV3(db); } },
    { from: 3, to: 4, apply: (db) => {
      calls.push(tdo.schemaVersion(db));
      db.exec("ALTER TABLE projects ADD COLUMN future TEXT");
      throw new Error("future failure");
    } },
    { from: 4, to: 5, apply: migrateToV5 },
    { from: 5, to: 6, apply: migrateToV6 },
  ];
  const before = upgraded.prepare("SELECT * FROM items ORDER BY id").all();
  assert.throws(() => runMigrations(fresh, undefined, steps, 6), /future failure/);
  assert.throws(() => runMigrations(upgraded, upgradedPath, steps, 6), /future failure/);
  assert.equal(fs.readdirSync(path.dirname(upgradedPath)).filter((name) => name.includes("-backup-")).length, 1, "one backup for the whole failed chain");
  assert.equal(tdo.schemaVersion(fresh), 0);
  assert.deepEqual(fresh.prepare("SELECT name FROM sqlite_schema").all(), []);
  assert.equal(tdo.schemaVersion(upgraded), 1);
  assert.deepEqual(upgraded.prepare("SELECT * FROM items ORDER BY id").all(), before);
  assert.deepEqual(calls, [0, 2, 3, 2, 3]);
  steps[3].apply = (db) => {
    assert.equal(tdo.schemaVersion(db), 3);
    db.exec("ALTER TABLE projects ADD COLUMN future TEXT");
  };
  const preview = tdo.planMigration(upgraded);
  runMigrations(fresh, undefined, steps, 6);
  assert.deepEqual(runMigrations(upgraded, undefined, steps, 6).changes, preview);
  assert.equal(tdo.schemaVersion(upgraded), 6);
  assert.equal(tdo.schemaVersion(fresh), 6);
  const schema = (db) => db.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all();
  assert.deepEqual(schema(fresh), schema(upgraded));
  assert.equal(tdo.SCHEMA, 7, "the production registry includes v7");
});

test("missing registry steps roll back earlier steps", async (t) => {
  const { runMigrations } = await import("../src/migrations/index.ts");
  const db = tdo.openDb(":memory:", { migrate: false });
  t.after(() => db.close());
  assert.throws(() => runMigrations(db, undefined, [
    { from: 0, to: 1, apply: (db) => db.exec("CREATE TABLE partial (id)") },
  ], 5), /No migration from schema v1/);
  assert.equal(tdo.schemaVersion(db), 0);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema").all(), []);
});

// Inject a second connection's commit at the lock boundary, deterministically simulating a writer
// that commits after the initial version/backup but before BEGIN IMMEDIATE acquires its lock.
function beforeMigrationLock(db, fn) {
  const exec = db.exec.bind(db);
  db.exec = (sql) => {
    if (sql === "BEGIN IMMEDIATE") {
      db.exec = exec;
      fn();
    }
    return exec(sql);
  };
}

test("migration rechecks a newer schema under lock instead of downgrading it", async (t) => {
  const dbPath = await v1Db();
  const db = tdo.openDb(dbPath, { migrate: false });
  const other = tdo.openDb(dbPath, { migrate: false });
  t.after(() => { db.close(); other.close(); });
  beforeMigrationLock(db, () => other.exec("PRAGMA user_version = 8"));
  assert.throws(() => tdo.migrateDb(db, dbPath), /schema v8 is newer/);
  assert.equal(tdo.schemaVersion(db), 8);
  assert.equal(db.prepare("SELECT count(*) AS n FROM items").get().n, 3);
});

test("migration cleans up its redundant backup when another writer finishes first", async (t) => {
  const dbPath = await v1Db();
  const db = tdo.openDb(dbPath, { migrate: false });
  const other = tdo.openDb(dbPath, { migrate: false });
  t.after(() => { db.close(); other.close(); });
  beforeMigrationLock(db, () => tdo.migrateDb(other));
  const result = tdo.migrateDb(db, dbPath);
  assert.deepEqual(result, { from: 7, to: 7, backup: undefined, changes: [] });
  assert.deepEqual(fs.readdirSync(path.dirname(dbPath)).filter((name) => name.includes("-backup-")), []);
});

test("migration computes id changes from data read under the write lock", async (t) => {
  const dbPath = await v1Db();
  const db = tdo.openDb(dbPath, { migrate: false });
  const other = tdo.openDb(dbPath, { migrate: false });
  t.after(() => { db.close(); other.close(); });
  const preview = tdo.planMigration(db);
  beforeMigrationLock(db, () => other.exec("INSERT INTO items (id, project_id, title, created_at, updated_at) VALUES (9, 1, 'concurrent', 'x', 'x')"));
  const result = tdo.migrateDb(db, dbPath);
  assert.equal(result.changes.length, preview.length + 1);
  assert.deepEqual(result.changes.find((row) => row.from === 9), { project: "a", from: 9, to: 3, title: "concurrent" });
  assert.equal(tdo.getItemByNumber(db, "a", 3).title, "concurrent");
});

test("newer databases are rejected without a backup and failed openDb closes its handle", async (t) => {
  const dbPath = path.join(tempDir(), "newer.db");
  const db = tdo.openDb(dbPath, { migrate: false });
  db.exec("PRAGMA user_version = 8");
  assert.throws(() => tdo.migrateDb(db, dbPath), /schema v8 is newer/);
  db.close();
  const { DatabaseSync } = await import("node:sqlite");
  const close = t.mock.method(DatabaseSync.prototype, "close");
  assert.throws(() => tdo.openDb(dbPath), /schema v8 is newer/);
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(fs.readdirSync(path.dirname(dbPath)).filter((name) => name.includes("-backup-")), []);
});

test("openDb creates a file database and reopens it at the same schema", () => {
  const dbPath = path.join(tempDir(), "nested", "tdo.db");
  const db = tdo.openDb(dbPath);
  tdo.addItem(db, { project: "local:~/code/widgets", title: "Persisted" });
  db.close();
  const reopened = tdo.openDb(dbPath);
  assert.equal(tdo.listItems(reopened)[0].title, "Persisted");
  reopened.close();
});

test("status notes from two handles on one file both survive", () => {
  const dbPath = path.join(tempDir(), "tdo.db");
  const a = tdo.openDb(dbPath);
  const b = tdo.openDb(dbPath);
  const item = tdo.addItem(a, { project: "local:~/code/widgets", title: "Shared" });
  tdo.setStatus(a, item, "done", "note A");
  tdo.setStatus(b, item, "done", "note B");
  assert.deepEqual(tdo.getItem(a, item).notes.map((note) => note.body), ["note A", "note B"]);
  a.close();
  b.close();
});

test("writes take the write lock before reading the item", () => {
  const dbPath = path.join(tempDir(), "tdo.db");
  const db = tdo.openDb(dbPath);
  const holder = tdo.openDb(dbPath);
  const item = tdo.addItem(db, { project: "local:~/code/widgets", title: "Locked" });

  const statements = [];
  const exec = db.exec.bind(db);
  db.exec = (sql) => { statements.push(sql); return exec(sql); };
  tdo.setStatus(db, item, "doing", "started");
  tdo.updateItem(db, item, { title: "Locked still" });
  assert.deepEqual(statements, ["BEGIN IMMEDIATE", "COMMIT", "BEGIN IMMEDIATE", "COMMIT"]);
  delete db.exec;

  db.exec("PRAGMA busy_timeout = 0");
  holder.exec("BEGIN IMMEDIATE");
  assert.throws(() => tdo.setStatus(db, item, "done", "blocked"), /locked|busy/i);
  assert.throws(() => tdo.updateItem(db, item, { title: "blocked" }), /locked|busy/i);
  assert.throws(() => tdo.deleteItem(db, item), /locked|busy/i);
  holder.exec("ROLLBACK");
  const after = tdo.getItem(db, item);
  assert.equal(after.status, "doing");
  assert.equal(after.title, "Locked still");
  assert.deepEqual(after.notes.map((note) => note.body), ["started"]);

  const removed = tdo.deleteItem(db, item);
  assert.equal(removed.title, "Locked still");
  assert.equal(tdo.getItem(db, item), undefined);
  assert.throws(() => tdo.updateItem(db, item, { title: "gone" }), /No tdo item/);
  assert.throws(() => tdo.deleteItem(db, item), /No tdo item/);
  db.close();
  holder.close();
});

test("formatters render lines, detail, and markdown", () => {
  const db = tdo.openDb(":memory:");
  const item = tdo.addItem(db, { project: "github.com/example/widgets", title: "Fix it", priority: "high", tags: ["ci"], fileRef: "a.ts:1", body: "why" });
  assert.equal(tdo.formatItemLine(item), "#1  high    Fix it  #ci  @ a.ts:1");
  assert.equal(tdo.formatItemLine(item, { showProject: true }), "widgets#1  high    Fix it  #ci  @ a.ts:1");
  assert.match(tdo.formatItemDetail(item), /priority: high[\s\S]*\n\nwhy$/);
  assert.equal(tdo.formatMarkdown([item]), `## github.com/example/widgets\n\n- [ ] #${item.id} Fix it (high #ci \`a.ts:1\`)\n`);
  const notes = [
    { seq: 1, createdAt: "2026-11-05T12:00:00.000Z", status: null, body: "first line\nsecond line" },
    { seq: 2, createdAt: "2026-11-06T12:00:00.000Z", status: "done", body: "fixed it" },
  ];
  assert.equal(tdo.formatMarkdown([{ ...item, notes }]), `## github.com/example/widgets\n\n- [ ] #${item.id} Fix it (high #ci \`a.ts:1\`)\n  - 2026-11-05: first line second line\n  - 2026-11-06 done: fixed it\n`);
  assert.equal(tdo.formatMarkdown([{ ...item, notes: undefined }]), tdo.formatMarkdown([item]));
  assert.equal(tdo.formatMarkdown([]), "");
  db.close();
});

test("grouped list renders bold project headers and per-project caps", () => {
  const db = tdo.openDb(":memory:");
  for (const [project, title, priority] of [["github.com/example/widgets", "w-low", "low"], ["github.com/example/widgets", "w-urgent", "urgent"], ["github.com/example/gadgets", "g-high", "high"]]) {
    tdo.addItem(db, { project, title, priority });
  }
  const items = tdo.listItems(db);
  assert.equal(tdo.formatGroupedList(items, { perProject: 1 }), [
    "widgets  github.com/example/widgets · 2 items, 1!",
    "  #2  urgent  w-urgent",
    "  … 1 more (tdo ls --project github.com/example/widgets -n 0)",
    "",
    "gadgets  github.com/example/gadgets · 1 item, 1!",
    "  #1  high    g-high",
  ].join("\n"));
  assert.match(tdo.formatGroupedList(items, { color: true }), /^\x1b\[1mwidgets\x1b\[22m/);
  assert.equal(tdo.formatGroupedList(items, { perProject: 1, reverse: true }), [
    "gadgets  github.com/example/gadgets · 1 item, 1!",
    "  #1  high    g-high",
    "",
    "widgets  github.com/example/widgets · 2 items, 1!",
    "  #1  low     w-low",
    "  … 1 more (tdo ls --project github.com/example/widgets -n 0)",
  ].join("\n"));
  assert.equal(tdo.formatGroupedList([]), "(nothing here)");
  assert.deepEqual(tdo.parseEditorText("title\r\n\r\nbody\n"), { title: "title", body: "body" });
});

test("paths follow XDG base directories with env and config overrides", () => {
  const home = tempDir();
  assert.equal(tdo.getDbPath({}, { home }), path.join(home, ".local", "share", "tdo", "tdo.db"));
  assert.equal(tdo.getConfigPath({}, home), path.join(home, ".config", "tdo", "config.json"));
  assert.equal(tdo.getDbPath({ XDG_DATA_HOME: "/data" }, { home }), path.join("/data", "tdo", "tdo.db"));
  assert.equal(tdo.getConfigPath({ XDG_CONFIG_HOME: "/cfg" }, home), path.join("/cfg", "tdo", "config.json"));
  // Relative XDG values are invalid per the spec and ignored.
  assert.equal(tdo.getDbPath({ XDG_DATA_HOME: "relative" }, { home }), path.join(home, ".local", "share", "tdo", "tdo.db"));
  assert.equal(tdo.getDbPath({ TDO_DB: "/x/y.db" }, { home }), "/x/y.db");
  assert.equal(tdo.getConfigPath({ TDO_CONFIG: "/x/c.json" }, home), "/x/c.json");
});

test("config file sets the database path and project aliases", () => {
  const home = tempDir();
  const env = { XDG_CONFIG_HOME: path.join(home, "cfg") };
  assert.deepEqual(tdo.loadConfig(env, home), { aliases: {} });

  fs.mkdirSync(path.join(home, "cfg", "tdo"), { recursive: true });
  const file = path.join(home, "cfg", "tdo", "config.json");
  fs.writeFileSync(file, JSON.stringify({ db: "~/backlog/tdo.db", aliases: { "github.com/me/widgets": "github.com/example/widgets" } }));
  const config = tdo.loadConfig(env, home);
  assert.equal(config.db, path.join(home, "backlog", "tdo.db"));
  assert.equal(tdo.getDbPath(env, { home }), path.join(home, "backlog", "tdo.db"));
  assert.equal(tdo.getDbPath({ ...env, TDO_DB: "/override.db" }, { home }), "/override.db");
  assert.equal(tdo.resolveProject(home, { env: { TDO_PROJECT: "github.com/me/widgets" }, home, config }).key, "github.com/example/widgets");

  fs.writeFileSync(file, "{ nope");
  assert.throws(() => tdo.loadConfig(env, home), /invalid JSON/);
  for (const floating of [true, false]) {
    fs.writeFileSync(file, JSON.stringify({ floating }));
    assert.equal(tdo.loadConfig(env, home).floating, floating);
  }
  for (const floating of ["true", 1, null, {}]) {
    fs.writeFileSync(file, JSON.stringify({ floating }));
    assert.throws(() => tdo.loadConfig(env, home), /"floating" must be a boolean/);
  }
  for (const worktree of [true, false]) {
    fs.writeFileSync(file, JSON.stringify({ worktree }));
    assert.equal(tdo.loadConfig(env, home).worktree, worktree);
  }
  fs.writeFileSync(file, JSON.stringify({ worktree: "yes" }));
  assert.throws(() => tdo.loadConfig(env, home), /"worktree" must be a boolean/);
  fs.writeFileSync(file, JSON.stringify({ perProject: 3 }));
  assert.equal(tdo.loadConfig(env, home).perProject, 3);
  fs.writeFileSync(file, JSON.stringify({ perProject: -1 }));
  assert.throws(() => tdo.loadConfig(env, home), /"perProject" must be a non-negative integer/);
  fs.writeFileSync(file, JSON.stringify({ aliases: { a: 1 } }));
  assert.throws(() => tdo.loadConfig(env, home), /"aliases" must map/);
});

test("config.local.json merges over config.json", async () => {
  const home = tempDir();
  const env = { XDG_CONFIG_HOME: path.join(home, "cfg") };
  const dir = path.join(home, "cfg", "tdo");
  fs.mkdirSync(dir, { recursive: true });
  const main = path.join(dir, "config.json");
  const local = path.join(dir, "config.local.json");
  assert.equal(tdo.getLocalConfigPath(env, home), local);
  assert.equal(tdo.getLocalConfigPath({ TDO_CONFIG: "/x/c.json" }, home), "/x/c.local.json");
  assert.equal(tdo.getLocalConfigPath({ TDO_CONFIG: "/x/conf" }, home), "/x/conf.local");

  // Local alone works.
  fs.writeFileSync(local, JSON.stringify({ perProject: 2 }));
  assert.equal(tdo.loadConfig(env, home).perProject, 2);

  fs.writeFileSync(main, JSON.stringify({
    db: "~/main.db", perProject: 5, floating: true,
    aliases: { a: "main-a", b: "main-b" },
    projects: { p: { issueIds: true, tracker: { provider: "github", repo: "o/r", labels: ["x"] } } },
  }));
  fs.writeFileSync(local, JSON.stringify({
    db: "~/local.db", floating: false,
    aliases: { b: "local-b", c: "local-c" },
    projects: { p: { tracker: { labels: ["y"] } }, q: { issueIds: false } },
  }));
  const expected = {
    db: path.join(home, "local.db"), perProject: 5, floating: false,
    aliases: { a: "main-a", b: "local-b", c: "local-c" },
    projects: { p: { issueIds: true, tracker: { provider: "github", repo: "o/r", labels: ["y"] } }, q: { issueIds: false } },
  };
  assert.deepEqual(tdo.loadConfig(env, home), expected);
  assert.deepEqual(await tdo.loadConfigAsync(env, home), expected);

  // A non-object replaces, e.g. `tracker: false` disables filing locally.
  fs.writeFileSync(local, JSON.stringify({ projects: { p: { tracker: false } } }));
  assert.equal(tdo.loadConfig(env, home).projects.p.tracker, false);

  // Errors name the offending file.
  fs.writeFileSync(local, "{ nope");
  assert.throws(() => tdo.loadConfig(env, home), (error) => error.message.includes(local) && /invalid JSON/.test(error.message));
  fs.writeFileSync(local, JSON.stringify({ floating: "yes" }));
  assert.throws(() => tdo.loadConfig(env, home), (error) => error.message.startsWith(local) && /"floating" must be a boolean/.test(error.message));

  // updateConfig writes the main file by default, the local file on request.
  fs.writeFileSync(local, JSON.stringify({ worktree: true }));
  tdo.updateConfig((raw) => ({ ...raw, issueIds: true }), env, home);
  assert.equal(JSON.parse(fs.readFileSync(main, "utf8")).issueIds, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(local, "utf8")), { worktree: true });
  tdo.updateConfig((raw) => ({ ...raw, perProject: 1 }), env, home, { local: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(local, "utf8")), { worktree: true, perProject: 1 });
  assert.equal(tdo.localConfigSets("perProject", env, home), true);
  assert.equal(tdo.localConfigSets("db", env, home), false);

  // Writes go through symlinks, including dangling ones, instead of replacing them.
  const target = path.join(home, "dotfiles", "config.local.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(local);
  fs.symlinkSync(target, local);
  tdo.updateConfig((raw) => ({ ...raw, worktree: false }), env, home, { local: true });
  assert.ok(fs.lstatSync(local).isSymbolicLink());
  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), { worktree: false });
});

test("v4 databases gain a nullable due date without changing items", async (t) => {
  const { runMigrations } = await import("../src/migrations/index.ts");
  const { SCHEMA_V2 } = await import("../src/migrations/v2.ts");
  const { migrateToV3 } = await import("../src/migrations/v3.ts");
  const { migrateToV4 } = await import("../src/migrations/v4.ts");
  const db = tdo.openDb(":memory:", { migrate: false });
  t.after(() => db.close());
  runMigrations(db, undefined, [
    { from: 0, to: 2, apply: (d) => d.exec(SCHEMA_V2) },
    { from: 2, to: 3, apply: migrateToV3 },
    { from: 3, to: 4, apply: migrateToV4 },
  ], 4);
  db.exec(`INSERT INTO projects (id, key, created_at) VALUES ('p', 'demo', 'x');
    INSERT INTO items (project_id, id, title, created_at, updated_at) VALUES ('p', 1, 'kept', 'x', 'x');`);
  const result = tdo.migrateDb(db);
  assert.deepEqual([result.from, result.to], [4, 7]);
  assert.equal(tdo.getItemByNumber(db, "demo", 1).dueDate, null);
  db.exec("UPDATE items SET due_date = '2026-05-01'");
  assert.equal(tdo.getItemByNumber(db, "demo", 1).dueDate, "2026-05-01");
  const fresh = tdo.openDb(":memory:");
  t.after(() => fresh.close());
  const schema = (d) => d.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
  assert.deepEqual(schema(db), schema(fresh));
});

test("due dates are validated, stored, filtered, cleared, and formatted", (t) => {
  const db = tdo.openDb(":memory:");
  t.after(() => db.close());
  assert.equal(tdo.parseDueDate("2026-02-28"), "2026-02-28");
  assert.equal(tdo.parseDueDate("2026-02-30"), undefined, "not a real calendar date");
  assert.equal(tdo.parseDueDate("2026-2-3"), undefined, "must be zero-padded");
  assert.equal(tdo.parseDueDate("none"), null);
  assert.throws(() => tdo.requireDueDate("2026-13-01"), /real calendar date/);

  const past = tdo.addItem(db, { project: "demo", title: "past", dueDate: "2000-01-01" });
  tdo.addItem(db, { project: "demo", title: "future", dueDate: "2999-12-31" });
  const none = tdo.addItem(db, { project: "demo", title: "no due" });
  assert.equal(past.dueDate, "2000-01-01");
  assert.equal(none.dueDate, null);
  assert.deepEqual(tdo.listItems(db, { overdue: true }).map((item) => item.id), [past.id]);

  assert.equal(tdo.updateItem(db, past, { dueDate: null }).dueDate, null);
  assert.deepEqual(tdo.listItems(db, { overdue: true }), []);
  const due = tdo.updateItem(db, none, { dueDate: "2000-01-02" });
  assert.match(tdo.formatItemLine(due), /due 2000-01-02$/);
  assert.match(tdo.formatItemDetail(due), /due: +2000-01-02 \(overdue\)/);
});
test("parseImport reads JSON exports and maps fields onto import items", () => {
  const items = tdo.parseImport(JSON.stringify([
    { id: 7, projectId: "uuid", project: "a/b", title: "first", body: "why", priority: "high", status: "doing", tags: ["ci"], fileRef: "src/a.ts:3", notes: [{ seq: 1, status: "open", body: "a note", createdAt: "x" }] },
    { title: "  second  " },
  ]));
  assert.deepEqual(items, [
    { title: "first", project: "a/b", body: "why", priority: "high", status: "doing", tags: ["ci"], fileRef: "src/a.ts:3", notes: ["a note"] },
    { title: "second" },
  ]);
  assert.deepEqual(tdo.parseImport(JSON.stringify({ title: "one" })), [{ title: "one" }], "a single object is accepted");
  assert.deepEqual(tdo.parseImport(JSON.stringify([{ title: "x", tags: "a, b" }]))[0].tags, ["a", "b"]);
  assert.throws(() => tdo.parseImport("[{}]"), /title must not be empty/);
  assert.throws(() => tdo.parseImport('[{"title":"x","priority":"meh"}]'), /unknown priority/);
  assert.throws(() => tdo.parseImport('[{"title":"x","status":"nope"}]'), /unknown status/);
  assert.throws(() => tdo.parseImport("{not json"), /invalid JSON/);
  assert.throws(() => tdo.parseImport("   "), /input is empty/);
});

test("parseImport reads Markdown checklists, metadata, headings, and notes", () => {
  const markdown = `## github.com/example/widgets

- [ ] #3 login test flakes (high #ci \`src/auth.test.ts:88\`)
  - 2026-01-02 done: added retries
- [x] #2 rename helpers (low)
- [x] #4 old idea (normal #cleanup dropped)
- [ ] plain title with (parens) but no meta
- [ ] (h) looks like metadata but is not a priority
- [ ] #9 next route (\`src/app/(marketing)/page.tsx:12\`)
- [ ] #123 hand-written title stays
`;
  assert.deepEqual(tdo.parseImport(markdown), [
    { title: "login test flakes", project: "github.com/example/widgets", status: "open", priority: "high", tags: ["ci"], fileRef: "src/auth.test.ts:88", notes: ["added retries"] },
    { title: "rename helpers", project: "github.com/example/widgets", status: "done", priority: "low" },
    { title: "old idea", project: "github.com/example/widgets", status: "dropped", priority: "normal", tags: ["cleanup"] },
    { title: "plain title with (parens) but no meta", project: "github.com/example/widgets", status: "open" },
    { title: "(h) looks like metadata but is not a priority", project: "github.com/example/widgets", status: "open" },
    { title: "next route", project: "github.com/example/widgets", status: "open", fileRef: "src/app/(marketing)/page.tsx:12" },
    { title: "#123 hand-written title stays", project: "github.com/example/widgets", status: "open" },
  ]);
});

test("importItems writes fresh per-project ids and skips or updates existing titles", (t) => {
  const db = tdo.openDb(":memory:");
  t.after(() => db.close());
  const project = tdo.projectFromKey("github.com/example/widgets");
  const existing = tdo.addItem(db, { project, title: "existing", body: "old body", priority: "low", tags: ["old"] });

  const result = tdo.importItems(db, { project, items: [
    { title: "existing", priority: "high" },
    { title: "fresh", status: "done" },
    { title: "fresh" },
  ] });
  assert.deepEqual(result.imported, { open: 0, doing: 0, done: 1, dropped: 0 });
  assert.equal(result.updated, 0, "an existing title is skipped by default");
  assert.equal(result.skipped, 2, "including a title repeated in the same payload");
  assert.equal(tdo.getItem(db, existing).priority, "low", "skipping leaves the item alone");

  const updatedResult = tdo.importItems(db, { project, update: true, items: [{ title: "existing", priority: "high", tags: ["new"], status: "doing", notes: ["a note"] }] });
  assert.equal(updatedResult.updated, 1);
  tdo.importItems(db, { project, update: true, items: [{ title: "existing", priority: "high", tags: ["new"], status: "doing", notes: ["a note"] }] });
  const updated = tdo.getItem(db, existing);
  assert.equal(updated.priority, "high");
  assert.deepEqual(updated.tags, ["new"]);
  assert.equal(updated.status, "doing");
  assert.equal(updated.body, "old body", "absent fields are left alone");
  assert.deepEqual(updated.notes.map((note) => note.body), ["a note"], "a repeated update does not duplicate notes");
  const fresh = tdo.listItems(db, { project: project.key, status: "done" })[0];
  assert.equal(fresh.title, "fresh");
  assert.equal(fresh.id, 2);

  const dry = tdo.importItems(db, { project, items: [{ title: "later", status: "dropped" }], dryRun: true });
  assert.equal(dry.imported.dropped, 1);
  assert.equal(dry.items[0].id, undefined);
  assert.equal(tdo.listItems(db, { project: project.key, query: "later" }).length, 0, "a dry run writes nothing");

  const other = tdo.importItems(db, { project: "github.com/example/gadgets", items: [{ title: "existing" }] });
  assert.equal(other.items[0].id, 1, "export ids are not reused: each project numbers from 1");

  const dryUpdate = tdo.importItems(db, { project, update: true, dryRun: true, items: [{ title: "existing", priority: "urgent", status: "done" }] });
  assert.equal(dryUpdate.updated, 1, "a dry run with --update reports the planned update");
  assert.equal(tdo.getItem(db, existing).priority, "high", "and writes nothing");
  assert.equal(tdo.getItem(db, existing).status, "doing");

  const multi = [{ title: "one", project: "github.com/example/one" }, { title: "two", project: "github.com/example/two" }];
  assert.throws(() => tdo.importItems(db, { project, items: multi }), /spans 2 projects .*--merge/);
  assert.equal(tdo.importItems(db, { project, items: multi, merge: true }).imported.open, 2, "--merge folds a multi-project payload in");
});

test("importing with --update stays local and never queues tracker operations", (t) => {
  const db = tdo.openDb(":memory:");
  t.after(() => db.close());
  const project = tdo.projectFromKey("github.com/example/widgets");
  const linked = tdo.addItem(db, { project, title: "linked", body: "old" });
  tdo.attachLink(db, linked, "github", project.key, "42", `https://${project.key}/issues/42`);
  const ops = () => db.prepare("SELECT count(*) AS n FROM link_ops").get().n;
  assert.equal(ops(), 0);

  const result = tdo.importItems(db, { project, update: true, items: [{ title: "linked", priority: "high", status: "done", notes: ["a local note"] }] });
  assert.equal(result.updated, 1);
  assert.equal(ops(), 0, "no update, close, reopen, or comment may be queued by import");
  const updated = tdo.getItem(db, linked);
  assert.equal(updated.priority, "high");
  assert.equal(updated.status, "done");
  assert.deepEqual(updated.notes.map((note) => note.body), ["a local note"]);
  assert.equal(result.warnings.length, 1);
});
test("mergeItems folds notes, tags, and a filed link into the keeper", () => {
  const db = tdo.openDb(":memory:");
  try {
    const project = "github.com/example/widgets";
    const keeper = tdo.addItem(db, { project, title: "keeper", tags: ["keep", "shared"] });
    const duplicate = tdo.addItem(db, { project, title: "duplicate", tags: ["Shared", "extra"] });
    tdo.addNote(db, keeper, "on the keeper");
    tdo.addNote(db, duplicate, "first duplicate note");
    tdo.addNote(db, duplicate, "second duplicate note");
    const url = "https://github.com/example/widgets/issues/45";
    tdo.attachLink(db, duplicate, "github", project, "45", url);

    const result = tdo.mergeItems(db, keeper, [duplicate]);
    assert.deepEqual(result.merged, [duplicate.id]);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.keeper.tags, ["extra", "keep", "shared"]);
    assert.deepEqual(result.keeper.notes.map((note) => note.body), ["on the keeper", "first duplicate note", "second duplicate note"]);
    assert.deepEqual(result.keeper.links.map((link) => [link.externalId, link.url]), [["45", url]]);
    assert.equal(tdo.getItem(db, duplicate), undefined);
    assert.deepEqual(tdo.listItems(db, { query: "duplicate note" }).map((item) => item.id), [keeper.id], "moved notes stay searchable");
  } finally { db.close(); }
});

test("mergeItems keeps the keeper's link and warns instead of re-pointing another", () => {
  const db = tdo.openDb(":memory:");
  try {
    const project = "github.com/example/widgets";
    const keeper = tdo.addItem(db, { project, title: "keeper" });
    const duplicate = tdo.addItem(db, { project, title: "duplicate" });
    tdo.attachLink(db, keeper, "github", project, "10", "https://github.com/example/widgets/issues/10");
    tdo.attachLink(db, duplicate, "github", project, "45", "https://github.com/example/widgets/issues/45");

    const result = tdo.mergeItems(db, keeper, [duplicate]);
    assert.equal(result.keeper.links.length, 1);
    assert.equal(result.keeper.links[0].externalId, "10");
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /#\d+: .*issues\/45 was not moved; keeper #\d+ already has a github link/);
    assert.match(result.warnings[0], /issue itself is left unchanged/);
  } finally { db.close(); }
});

test("mergeItems rejects empty, repeated, and cross-project duplicates", () => {
  const db = tdo.openDb(":memory:");
  try {
    const keeper = tdo.addItem(db, { project: "github.com/example/widgets", title: "keeper" });
    const sibling = tdo.addItem(db, { project: "github.com/example/widgets", title: "sibling" });
    const foreign = tdo.addItem(db, { project: "github.com/example/gadgets", title: "foreign" });
    assert.throws(() => tdo.mergeItems(db, keeper, []), /at least one duplicate/);
    assert.throws(() => tdo.mergeItems(db, keeper, [keeper]), /listed more than once/);
    assert.throws(() => tdo.mergeItems(db, keeper, [sibling, sibling]), /listed more than once/);
    assert.throws(() => tdo.mergeItems(db, keeper, [foreign]), /belongs to github\.com\/example\/gadgets/);
    assert.ok(tdo.getItem(db, sibling));
  } finally { db.close(); }
});
