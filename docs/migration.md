# Migration from pre-release configurations

Before the first release, KELVYRON projects used either a config with `configVersion` "2.0" or the Markdown orchestrator layout; both are migrated to the current configuration format, `configVersion` "1". A config with `configVersion` "2.1" needs no migration: "2.1" is the former name of format 1 and is read as is.

`kelvyron update` detects the version and prints a plan. It changes nothing. `kelvyron update --apply` requires an approval for `migration.apply` on `workspace:<absolute path>`.

## Recognized pre-release layouts

- Layout A: `.bootstrap/config.json` with `configVersion` "2.0" (or "2"), optionally `.bootstrap/tasks.json` (array of tasks with title and status).
- Layout B: the Markdown orchestrator paradigm, detected by `docs/ORCHESTRATOR.md` or a CLAUDE.md that references the orchestrator, optionally `.claude/agents/*.md`.

A layout that matches neither is reported as having no migration path; nothing is guessed.

## What apply does

1. Backs up the touched files to the project's protected directory, `<KELVYRON_HOME>/projects/<projectId>/backups/migration-<time>/`, and checkpoints the state. (A project whose protected data is still in its `.bootstrap/` folder, not yet relocated, keeps its backups in `.bootstrap/backups/`.)
2. Layout A: rewrites the config to the current format, version 1 (mode names mapped, `maxParallel`/`maxWorkers` to `resources.maxConcurrency`, unknown keys kept under `legacy`). Project-level security keys are moved to `legacy` and not honored, because security settings come only from the global config. Imports tasks idempotently; tasks marked done in the old config are imported as COMPLETED with a recorded exception "imported as completed from v2; not re-validated"; unknown statuses become DRAFT.
3. Layout B: nothing is rewritten; run `kelvyron init`. Existing Markdown, subagents and CLAUDE.md content stay as they are.
4. Validates that the config loads and the state passes integrity checks, and writes `reports/migration-<time>.md` in the project's workspace folder (`.bootstrap/` or `.kelvyron/`).

Nothing is deleted. `kelvyron update --rollback migration-<time>` restores the files and the state checkpoint. It requires an approval for `migration.apply` on `workspace:<absolute path>:rollback:migration-<time>`.

Until migration, a pre-release project config is ignored (with a warning) so that its keys are not misinterpreted.
