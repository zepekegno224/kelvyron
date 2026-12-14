# Migration from v2

A v2 installation (the Markdown orchestrator or a `configVersion` "2.0" config) is migrated to the current configuration format, version 1. A config with `configVersion` "2.1" needs no migration: "2.1" is the former name of format 1 and is read as is.

`bootstrap update` detects the version and prints a plan. It changes nothing. `bootstrap update --apply` requires an approval for `migration.apply` on `workspace:<absolute path>`.

## Recognized v2 layouts

- Layout A: `.bootstrap/config.json` with `configVersion` "2.0" (or "2"), optionally `.bootstrap/tasks.json` (array of tasks with title and status).
- Layout B: the Markdown orchestrator paradigm, detected by `docs/ORCHESTRATOR.md` or a CLAUDE.md that references the orchestrator, optionally `.claude/agents/*.md`.

These layouts are an assumption about what "v2" means in your environment; no v2 implementation was available in this repository. If your v2 differs, the plan reports it as having no migration path rather than guessing.

## What apply does

1. Backs up the touched files to `.bootstrap/backups/migration-<time>/` and checkpoints the state.
2. Layout A: rewrites the config to the current format, version 1 (mode names mapped, `maxParallel`/`maxWorkers` to `resources.maxConcurrency`, unknown keys kept under `legacy`). Project-level security keys are moved to `legacy` and not honored, because security settings come only from the global config. Imports tasks idempotently; tasks marked done in v2 are imported as COMPLETED with a recorded exception "imported as completed from v2; not re-validated"; unknown statuses become DRAFT.
3. Layout B: nothing is rewritten; run `bootstrap init`. Existing Markdown, subagents and CLAUDE.md content stay as they are.
4. Validates that the config loads and the state passes integrity checks, and writes `.bootstrap/reports/migration-<time>.md`.

Nothing is deleted. `bootstrap update --rollback migration-<time>` restores the files and the state checkpoint (it requires an approval for `migration.apply` on `workspace:<path>:rollback`).

Until migration, a v2 project config is ignored (with a warning) so that its keys are not misinterpreted.
