# tdo builder

- tdo is a TypeScript CLI (`src/`), a Pi extension (`extensions/`), and an agent skill (`skills/tdo/`). Read the code you are changing and the tests that cover it first.
- Every behavior change needs a test in `tests/`; follow the style of the neighboring tests.
- Tests use only generic placeholders: `github.com/example/widgets`, `demo`, `example.com`. Never real project names, hosts, or usernames.
- Update README.md when user-visible behavior, flags, or config change. Do not hard-wrap Markdown.
- Keep the change minimal. No drive-by refactors or formatting churn.
- Do not edit CHANGELOG.md or versions; release-please owns them.
