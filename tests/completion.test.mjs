import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const { run } = await import("../src/cli.ts");

const SHELLS = ["zsh", "bash", "fish"];

function invoke(...argv) {
  const out = [];
  const err = [];
  const code = run(argv, { out: (text) => out.push(text), err: (text) => err.push(text), cwd: process.cwd(), env: {} });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("completion prints a script for each supported shell", () => {
  for (const shell of SHELLS) {
    const { code, out, err } = invoke("completion", shell);
    assert.equal(code, 0, shell);
    for (const command of ["add", "ls", "show", "edit", "done", "sync", "tracker", "completion", "help"]) {
      assert.match(out, new RegExp(`\\b${command}\\b`), `${shell} mentions ${command}`);
    }
    const flag = (name) => (shell === "fish" ? new RegExp(`-l ${name}`) : new RegExp(`--${name}`));
    assert.match(out, flag("json"), `${shell} completes --json`);
    assert.match(out, flag("project"), `${shell} completes --project`);
    assert.match(out, flag("db"), `${shell} completes --db`);
    assert.match(out, /ls --json/, `${shell} completes item ids from tdo ls --json`);
    assert.match(out, /\btags\b/, `${shell} completes tags from tdo tags`);
    assert.match(out, /timeout 2 tdo/, `${shell} bounds the dynamic lookups`);
    assert.match(err, /install:/, `${shell} prints an install hint to stderr`);
  }
});

test("completion output is shell syntax when the shell is available", () => {
  for (const shell of SHELLS) {
    const script = invoke("completion", shell).out;
    const checked = spawnSync(shell, ["-n"], { input: script, encoding: "utf8" });
    if (checked.error?.code === "ENOENT") continue;
    assert.equal(checked.status, 0, `${shell} -n: ${checked.stderr}`);
  }
});

test("an invalid completion shell is a usage error", () => {
  assert.throws(() => invoke("completion", "powershell"), /unsupported shell: powershell/);
  assert.throws(() => invoke("completion"), /usage: tdo completion/);
});
