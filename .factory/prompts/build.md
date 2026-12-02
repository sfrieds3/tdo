# {{spec.title}}

## Goal
{{spec.goal}}

## Acceptance criteria
{{spec.acceptance}}

{{#spec.paths}}
## Scope
Stay inside:
{{spec.paths}}
{{/spec.paths}}

The factory then runs `pnpm typecheck`, `pnpm test`{{#spec.verify}}, and{{/spec.verify}}
{{spec.verify}}
in this worktree. Run them yourself before finishing.

Finish with a summary written as a PR description: what changed and why, decisions you made, and anything a reviewer should check. Do not mention factory or tdo ids.
