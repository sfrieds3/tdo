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
    for (const command of ["add", "ls", "show", "edit", "done", "sync", "tracker", "completion", "help", "log", "merge", "trash", "restore", "mv", "prune", "import"]) {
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

test("zsh passes command names and summaries to its native description renderer", (t) => {
  const checked = spawnSync("zsh", ["-f", "-c", `
    source /dev/stdin
    _describe() {
      local -a entries=("\${(@P)4}")
      print -rl -- "\${entries[@]}"
    }
    words=(tdo sh) CURRENT=2 _tdo
  `], { input: invoke("completion", "zsh").out, encoding: "utf8" });
  if (checked.error?.code === "ENOENT") return t.skip("zsh not installed");
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /^show:Show item details$/m);
  assert.match(checked.stdout, /^log:Show item history$/m);
});

test("fish displays summaries only when completing command names", (t) => {
  const checked = spawnSync("fish", ["--no-config", "-c", `
    source /dev/stdin
    complete -C 'tdo sh'
    complete -C 'tdo help sh'
  `], { input: invoke("completion", "fish").out, encoding: "utf8" });
  if (checked.error?.code === "ENOENT") return t.skip("fish not installed");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout, "show\tShow item details\n");
});

test("Bash inserts only the command name", (t) => {
  const checked = spawnSync("bash", ["--noprofile", "--norc", "-c", `
    source /dev/stdin
    COMP_WORDS=(tdo sh)
    COMP_CWORD=1
    _tdo
    printf '%s\\n' "\${COMPREPLY[@]}"
  `], { input: invoke("completion", "bash").out, encoding: "utf8" });
  if (checked.error?.code === "ENOENT") return t.skip("bash not installed");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(checked.stdout, "show\n");
});

test("an invalid completion shell is a usage error", () => {
  assert.throws(() => invoke("completion", "powershell"), /unsupported shell: powershell/);
  assert.throws(() => invoke("completion"), /usage: tdo completion/);
});
