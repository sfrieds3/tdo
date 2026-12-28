import assert from "node:assert/strict";
import * as fs from "node:fs";
import test from "node:test";

const SKILL = fs.readFileSync(new URL("../skills/tdo/SKILL.md", import.meta.url), "utf8");
const { run } = await import("../src/cli.ts");

function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "SKILL.md starts with frontmatter");
  return Object.fromEntries(match[1].split("\n").map((line) => {
    const index = line.indexOf(":");
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
  }));
}

test("skill frontmatter follows the Agent Skills format", () => {
  const meta = frontmatter(SKILL);
  assert.equal(meta.name, "tdo");
  assert.match(meta.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(meta.description.length > 50 && meta.description.length <= 1024);
});

test("skill distinguishes approved linked GitHub issues from local bookkeeping and filing consent", () => {
  assert.match(SKILL, /Never put tdo ids in commit messages/);
  assert.match(SKILL, /issue sync enabled \(a valid, approved GitHub tracker\)/);
  assert.match(SKILL, /Closes https:\/\/HOST\/OWNER\/REPO\/issues\/42/);
  assert.match(SKILL, /confirmed existing open\/closed link/);
  assert.match(SKILL, /never substitute the local tdo id/);
  assert.match(SKILL, /disabled, missing, invalid, unapproved\/changed/);
  assert.match(SKILL, /Never run `tdo push`, `tdo tracker approve`/);
  assert.doesNotMatch(SKILL, /Reference a GitHub issue.*only if the user asks/);
});

test("skill checks for semantically similar active items before adding", () => {
  const section = /## Check for duplicates before adding\n([\s\S]*?)\n## /.exec(SKILL);
  assert.ok(section, "skill has a duplicate-check section");
  const text = section[1];
  assert.match(text, /Before every `tdo add`/);
  assert.match(text, /tdo ls --json/);
  assert.match(text, /semantic similarity/);
  assert.match(text, /identical title is not required/);
  assert.match(text, /No likely duplicate:\*\* proceed/);
  assert.match(text, /still wants a separate item/);
  assert.match(text, /update the existing one instead/);
  assert.match(text, /Never merge, drop, or discard/);
  assert.match(SKILL, /run the duplicate check below, then add it right away/);
});

test("every tdo command the skill documents parses", () => {
  const usage = [];
  run(["help", "all"], { out: (text) => usage.push(text), cwd: process.cwd(), env: {} });
  const commands = new Set([...SKILL.matchAll(/^tdo ([a-z]+)/gm)].map((match) => match[1]));
  assert.ok(commands.size >= 6);
  for (const command of commands) assert.match(usage.join("\n"), new RegExp(`tdo ${command}\\b|${command}\\|`), `usage documents ${command}`);
  for (const flag of ["--source", "--json", "-q", "-t", "-p", "-s", "-m", "-f", "-b"]) assert.ok(SKILL.includes(flag), `skill mentions ${flag}`);
});
