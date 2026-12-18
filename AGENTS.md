# Working on tdo

`tdo` is a per-project backlog with a CLI, a Pi extension, and a bundled agent skill. Use Node.js 22.18 or newer and the pnpm version pinned in `package.json`. The CLI runs TypeScript directly with Node's type stripping: use erasable TypeScript syntax and explicit `.ts` extensions on local imports. Keep the CLI free of runtime dependencies.

## Where to make changes

- `src/bin.mjs` starts the CLI; `src/cli.ts` handles commands and output, and `src/completion.ts` handles shell completions.
- `src/core.ts` owns SQLite queries, configuration, and project resolution. `src/store.ts` exposes typed operations over local SQLite or SSH; keep SQLite handles on the database host.
- `extensions/tdo.ts` is the Pi front end. Use the async store for remote operations so SSH doesn't block Pi's event loop.
- `skills/tdo/SKILL.md` is the agent-facing guide for using `tdo`. When changing user-facing commands, check the README, bundled skill, completions, and `--json` output for corresponding updates.

## Verify changes

- Run `pnpm install --frozen-lockfile` to set up dependencies and `pnpm check` to run type checking and tests. For a focused run, use `node --test tests/cli.test.mjs` or the relevant file in `tests/`.
- Use a temporary `TDO_DB`, an isolated `TDO_CONFIG`, and a generic `TDO_PROJECT` for manual CLI tests. Follow existing test fixtures for fake SSH and tracker calls; don't use a real backlog, real credentials, or live services in tests.
- Treat shipped migrations in `src/migrations/` as immutable. Add a self-contained step in `src/migrations/index.ts` and test existing-data upgrades, fresh/upgraded schema equivalence, and rollback. The migration runner owns the transaction and `user_version`.
- Use Conventional Commits for commits and PR titles; release-please uses them to determine releases. `just hooks` enables the local commit-msg check.
