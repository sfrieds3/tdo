import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const tdo = await import("../src/core.ts");
const tracker = await import("../src/trackers/config.ts");

const USER_SCHEMA = JSON.parse(fs.readFileSync(new URL("../assets/config.schema.json", import.meta.url), "utf8"));
const REPO_SCHEMA = JSON.parse(fs.readFileSync(new URL("../assets/repo-config.schema.json", import.meta.url), "utf8"));
const CORE = fs.readFileSync(new URL("../src/core.ts", import.meta.url), "utf8");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdo-schema-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Keys of a destructuring assignment, read from source so the schema can't silently drift. */
function destructuredKeys(pattern) {
  const match = pattern.exec(CORE);
  assert.ok(match, `no match for ${pattern}`);
  return match[1].split(",").map((key) => key.trim()).filter(Boolean).sort();
}

test("config schemas are draft 2020-12 object schemas named after their files", () => {
  for (const [schema, file] of [[USER_SCHEMA, "config.schema.json"], [REPO_SCHEMA, "repo-config.schema.json"]]) {
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(schema.type, "object");
    assert.ok(schema.$id.endsWith(`/assets/${file}`), `${schema.$id} should end with ${file}`);
    assert.equal(schema.properties.$schema.type, "string");
  }
});

test("schema properties match the keys the loaders read", () => {
  const userKeys = destructuredKeys(/const \{ ([^}]+) \} = parsed as \{ db\?: unknown/);
  const repoKeys = destructuredKeys(/const \{ ([^}]+) \} = parsed as \{ project\?: unknown/);
  assert.deepEqual(userKeys, Object.keys(USER_SCHEMA.properties).filter((key) => key !== "$schema").sort());
  assert.deepEqual(repoKeys, Object.keys(REPO_SCHEMA.properties).filter((key) => key !== "$schema").sort());
});

test("both schemas share one tracker definition", () => {
  assert.deepEqual(USER_SCHEMA.$defs.tracker, REPO_SCHEMA.$defs.tracker);
});

const USER_EXAMPLES = {
  db: "~/backlog/tdo.db",
  aliases: { "github.com/me/widgets": "github.com/example/widgets" },
  perProject: 3,
  floating: true,
  worktree: true,
  statusline: true,
  issueIds: true,
  tracker: { provider: "github" },
  providers: { demo: { command: ["demo-tdo-provider"] } },
  projects: { "github.com/example/widgets": { tracker: { provider: "github", labels: ["backlog"] }, issueIds: true } },
};

test("every user config key in the schema loads, and $schema is ignored", (t) => {
  const home = tempDir(t);
  fs.mkdirSync(path.join(home, "tdo"));
  fs.writeFileSync(path.join(home, "tdo", "config.json"), JSON.stringify({ $schema: USER_SCHEMA.$id, ...USER_EXAMPLES }));
  const config = tdo.loadConfig({ XDG_CONFIG_HOME: home }, home);
  assert.equal(config.db, path.join(home, "backlog", "tdo.db"));
  for (const key of Object.keys(USER_EXAMPLES)) assert.ok(key in config, `loadConfig dropped ${key}`);
});

test("$schema survives a config rewrite and never reaches tracker settings", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ $schema: USER_SCHEMA.$id, db: path.join(dir, "tdo.db") }));
  tdo.updateConfig((raw) => ({ ...raw, perProject: 2 }), { TDO_CONFIG: file }, dir);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.$schema, USER_SCHEMA.$id);
  assert.equal(saved.perProject, 2);
  assert.deepEqual(tracker.parseOverride({ provider: "github", $schema: USER_SCHEMA.$id }, ".tdo/config.json"), { provider: "github" });
});

test("a repository config with $schema still resolves project and tracker", (t) => {
  const repo = tempDir(t);
  fs.mkdirSync(path.join(repo, ".tdo"));
  const file = path.join(repo, ".tdo", "config.json");
  fs.writeFileSync(file, JSON.stringify({ $schema: REPO_SCHEMA.$id, project: "example/widgets", tracker: { provider: "github" } }));
  assert.deepEqual(tdo.readRepoConfig(repo), { file, project: "example/widgets", tracker: { provider: "github" } });
});
