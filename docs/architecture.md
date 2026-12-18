# Architecture

KELVYRON has five layers. Each depends only on the layers below it through explicit interfaces.

```
Layer 1  Company Operating System   company/ (workflows, knowledge, deliverables), agent contracts by domain. Optional.
Layer 2  Orchestration Engine       runtime/core: orchestrator, task, workflow, delegation, parallelism, validation, recovery, state (StateManager, FileStorage, SqliteStorage)
Layer 3  Project Intelligence       runtime/discovery: discovery, detectors, classifier, capability registry, profile
Layer 4  Adapters                   runtime/adapters: AI providers, agent providers, git, research
Layer 5  Target Environment         the workspace: repository, business or startup workspace, docs, infra, empty or unknown
Cross-cutting: runtime/security (classification, approvals, guard, audit, redaction, authority)
```

## One runtime, two interaction modes

`runtime/core/runtime.mjs` assembles every service. The CLI (CLI_FIRST) and agent sessions (AGENT_FIRST, through the same CLI and the guard hook) construct the same runtime against the same protected project state (`<KELVYRON_HOME>/projects/<projectId>/`). There is no second orchestration path.

## Request flow

1. `plan` loads or computes the project profile, selects a workflow for the mode (or the one named), expands sub-workflows and conditions, and creates tasks with dependencies, owners and acceptance criteria.
2. `run` recovers interrupted work, then repeatedly takes READY tasks, plans a conflict-free batch (adaptive parallelism, max 5 by default), and dispatches each to an executor:
   - `discovery`: local, read-only.
   - `ai` (analysis, planning, document, deliverable, research, review): context package, AI Service, structured output, deliverable. Such a task, research included (its sources are gathered first), can run as a read-only agent mission instead, depending on `providers.ai.useAgentsForAnalysis` (`auto`, the default, does so when no AI provider has an API key and an agent provider is available; `always`; `never`).
   - `agent` (implementation and similar): mission through an Agent Execution Provider, or the current agent session in AGENT_FIRST.
   - `validation`: configured quality gate commands, or the detected test command.
   - `gate`: human decision through the approval engine (or the agents, under a mandate the person granted).
   - `consolidation`: compares a completed implementation with its independent review and writes the cross-provider review report.
   - `materialize`: creates the tasks a person approved (objective delivery).
3. Each result moves the task to REVIEW, then the Validation Engine runs mandatory checks (acceptance criteria with evidence, no secrets, schema, evidence levels, scope, quality gates). PASS completes the task; FAIL fails it; anything unverified stays in REVIEW for a human.
4. Any operation that needs approval raises UNAUTHORIZED; the orchestrator files a specific approval request and blocks the task. When a human grants it, the next run unblocks and continues.

## State

State lives in the protected project directory `<KELVYRON_HOME>/projects/<projectId>/`, outside the workspace (projects in the legacy layout keep it in the workspace `.bootstrap/`). Canonical state is `state/<collection>.json` there: one document per collection with schema version, revision, checksum and items. Writes go through `StateManager.transact` under a cross-process lock and are atomic (temp file, fsync, rename). `ACTIVE.md` and reports, in the workspace folder, are generated views. Collections: project, profile, capabilities, tasks, workflowRuns, agents, messages, missions, delegations, deliverables, knowledge, sources, usage, contexts, operations, providers, recoveryReports. Two storage backends implement the same interface, chosen with `storage.backend` (`auto`, `file` or `sqlite`). With `auto`, a project that already has JSON state stays on file storage and a new project gets SQLite; `kelvyron init` pins the choice in the project config.
- `file`: the JSON documents above. Each write rewrites its whole collection, so writes slow down as a collection grows.
- `sqlite`: `state.db` in the protected project directory, through the built-in `node:sqlite` module (Node 22.5 or later, no dependency). Only changed records are written, each row carries a sha256 of its JSON checked on read, every write is one SQLite transaction, and writers are serialized by the same lock file. Checkpoints are `VACUUM INTO` copies.

`kelvyron storage migrate --to sqlite` copies all state after an integrity check and a checkpoint, verifies the copy, switches the project config and keeps the old copy. Going back works the same way (`--to file`); leftover data of the target backend from an earlier migration is moved into `<KELVYRON_HOME>/projects/<projectId>/backups/storage-<date>/`, never overwritten or deleted. PostgreSQL is not implemented.

## Determinism boundary

AI output is data. It cannot change task status, approvals, priorities locked by a human, quality gates or security policy (`sanitizeAiRecommendation`, task engine invariants, guard). Classification, authorization, validation aggregation and state transitions are deterministic code.
