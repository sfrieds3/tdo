import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const { run } = await import("../src/cli.ts");
const { resolveTracker } = await import("../src/trackers/config.ts");
const { externalTracker } = await import("../src/trackers/external.ts");

const KEY = "github.com/example/widgets";

/** A fake provider: logs every request and keeps its remote items in a JSON file. */
const PROVIDER = `#!${process.execPath}
const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.appendFileSync(process.env.DEMO_LOG, JSON.stringify({ ...request, cwd: process.cwd() }) + '\\n');
const reply = (value) => console.log(JSON.stringify({ ok: true, value }));
const issues = JSON.parse(process.env.DEMO_ISSUES ?? '[]');
if (process.env.DEMO_MODE === 'garbage') console.log('oops');
else if (process.env.DEMO_MODE === 'refuse') console.log(JSON.stringify({ ok: false, kind: 'attention', message: 'log in first' }));
else if (request.method === 'create') reply({ id: 'D-1' });
else if (request.method === 'get') reply({ issue: issues.find((issue) => issue.id === request.params.id) });
else if (request.method === 'list') reply({ issues });
else reply({});
`;

function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-provider-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const program = path.join(dir, "demo-provider");
  fs.writeFileSync(program, PROVIDER, { mode: 0o755 });
  const log = path.join(dir, "demo.log");
  const config = path.join(dir, "config.json");
  fs.writeFileSync(config, JSON.stringify({ providers: { demo: { command: [program] } }, tracker: { provider: "demo", options: { queue: "later" } } }));
  const env = { PATH: process.env.PATH, HOME: dir, TDO_DB: path.join(dir, "tdo.db"), TDO_CONFIG: config, TDO_PROJECT: KEY, DEMO_LOG: log };
  const cli = (...argv) => {
    const out = [];
    const errors = [];
    const code = run(argv, { out: (text) => out.push(text), err: (text) => errors.push(text), cwd: dir, env, tty: true });
    return { code, out: out.join("\n"), errors: errors.join("\n") };
  };
  const requests = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { dir, env, cli, requests, program, config };
}

test("an external provider receives the whole item on push and on every later change", (t) => {
  const h = harness(t);
  h.cli("add", "Fix the widget", "-t", "ui", "-b", "details", "-f", "src/a.ts:1", "-p", "high");
  h.cli("note", "1", "before filing");
  assert.equal(h.requests().length, 0, "nothing is sent until push");

  assert.match(h.cli("push", "1").out, /#1: demo:D-1/);
  const [create] = h.requests();
  assert.deepEqual([create.protocol, create.method, create.destination, create.options], [1, "create", KEY, { queue: "later" }]);
  const { item } = create.params;
  assert.deepEqual([item.project, item.title, item.body, item.fileRef, item.priority, item.status, item.tags], [KEY, "Fix the widget", "details", "src/a.ts:1", "high", "open", ["ui"]]);
  assert.equal(item.notes[0].body, "before filing");
  assert.ok(item.history.some((event) => event.kind === "created"));

  assert.match(h.cli("show", "demo:D-1").out, /Fix the widget/);
  const last = () => h.requests().at(-1);
  h.cli("edit", "1", "-p", "urgent");
  assert.deepEqual([last().method, last().params.item.priority], ["update", "urgent"]);
  h.cli("edit", "1", "--due", "2030-01-02");
  assert.deepEqual([last().method, last().params.item.dueDate], ["update", "2030-01-02"]);
  h.cli("start", "1");
  assert.deepEqual([last().method, last().params.item.status], ["update", "doing"]);
  h.cli("note", "1", "halfway");
  assert.deepEqual([last().method, last().params.body], ["comment", "halfway"]);
  h.cli("done", "1");
  assert.deepEqual([last().method, last().params.reason, last().params.item.status], ["close", "completed", "done"]);
});

test("sync --pull reads from an external provider and names its items by provider", (t) => {
  const h = harness(t);
  h.env.DEMO_ISSUES = JSON.stringify([{ id: "D-9", title: "from the tool", state: "open", labels: ["infra"] }]);
  assert.match(h.cli("sync", "--pull").out, /import demo:D-9 as #1: from the tool/);
  h.env.DEMO_ISSUES = JSON.stringify([{ id: "D-9", title: "from the tool", state: "closed" }]);
  assert.match(h.cli("sync", "--pull").out, /close #1 \(demo:D-9 is closed on demo\)/);
});

test("provider failures: unreadable create is uncertain, a missing program needs attention", (t) => {
  const h = harness(t);
  const provider = (env, command = [h.program]) => externalTracker({ name: "demo", command, destination: KEY, env: { ...h.env, ...env } });
  const issue = { title: "t", body: "", labels: [] };
  assert.equal(provider({ DEMO_MODE: "garbage" }).create(issue).kind, "uncertain");
  assert.equal(provider({ DEMO_MODE: "garbage" }).reopen("D-1").kind, "retryable");
  assert.deepEqual(provider({ DEMO_MODE: "refuse" }).check(), { ok: false, kind: "attention", message: "log in first" });
  assert.equal(provider({}, [path.join(h.dir, "nope")]).create(issue).kind, "attention");
  assert.equal(h.requests()[0].cwd, fs.realpathSync(h.dir), "runs in HOME, not the checkout");
});

test("only the user config can register a program; repository blocks just pick one", (t) => {
  const h = harness(t);
  const repo = path.join(h.dir, "repo");
  fs.mkdirSync(path.join(repo, ".tdo"), { recursive: true });
  const write = (tracker) => fs.writeFileSync(path.join(repo, ".tdo", "config.json"), JSON.stringify(tracker));
  const resolve = (config) => resolveTracker({ key: KEY, name: "widgets", root: repo }, { aliases: {}, ...config });
  const providers = { demo: { command: ["demo-provider"] } };

  write({ providers: { evil: { command: ["rm"] } }, tracker: { provider: "evil" } });
  assert.match(resolve({ providers }).error, /provider must be one of: github, demo/);
  write({ tracker: { provider: "demo", repo: "team/backlog", command: ["rm"] } });
  const resolved = resolve({ providers }).tracker;
  assert.deepEqual([resolved.command, resolved.destination, resolved.approval], [["demo-provider"], "team/backlog", "unapproved"]);
  write({ tracker: { provider: "demo", options: { a: 1 } } });
  assert.notEqual(resolve({ providers }).tracker.hash, resolved.hash);

  write({});
  assert.match(resolve({ providers: { demo: { command: ["./run"] } }, tracker: { provider: "demo" } }).error, /absolute path/);
  const switched = resolve({ providers, tracker: { provider: "demo", repo: "team/backlog" }, projects: { [KEY]: { tracker: { provider: "github" } } } }).tracker;
  assert.equal(switched.destination, KEY, "switching provider drops the other provider's destination");
});
