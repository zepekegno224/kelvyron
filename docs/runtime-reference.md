# Runtime reference

All services are created by `createRuntime(root, { env, overrides })` in `runtime/core/runtime.mjs`.

| Service | Module | Responsibility |
|---|---|---|
| `config` | `core/config/config.mjs` | Layered config: defaults < global `~/.kelvyron/config.json` < project `.kelvyron/config.json` < overrides. `security` only from defaults and global (project may only add protected branches). Validated by `schemas/config.schema.json`. A project file from another version is ignored until migrated. |
| `state` | `core/state-manager/state-manager.mjs` | Atomic, locked, revisioned, checksummed collections; schema validation; checkpoints; integrity verification; storage backends `FileStorage` and `SqliteStorage` (`core/state-manager/sqlite-storage.mjs`). |
| `audit` | `security/audit-log.mjs` | Hash-chained JSONL audit log with redaction. |
| `secrets` | `security/provider-secrets.mjs` | Provider API keys stored from the web UI (anthropic, openai, gemini, xai, brave): write-only, read only when an AI provider or web research builds a request and the environment variable is not set; held by the approval daemon in daemon mode. Not created inside an agent sandbox. |
| `approvals`, `guard` | `security/approval-engine.mjs`, `security/execution-guard.mjs` | Approval lifecycle and the single enforcement point. |
| `tasks` | `core/task-engine/task-engine.mjs` | Task records, valid transitions, dependency readiness, cycle detection, idempotent creation, execution claims, bounded retries, prioritization. |
| `workflows` | `core/workflow-engine/workflow-engine.mjs` | Versioned definitions (built-in, `company/workflows`, `.kelvyron/workflows`), conditions, gates, nested sub-workflows, run status. |
| `validation` | `core/validation/validation-engine.mjs`, `quality-gates.mjs` | Methods: schema, acceptance, command, files, contains, nonEmpty, secrets, evidence, scope, human; the orchestrator also records `agents` when a critic settles an undecided result under a mandate. Statuses PASS, FAIL, SKIP, UNKNOWN. |
| `delegation` | `core/delegation/delegation-engine.mjs` | Decomposition (AI-proposed or supplied), capability matching, contracts, aggregation, conflicts, escalation, reassignment. |
| scheduler | `core/parallelism/scheduler.mjs` | Conflict-free batches, provider limits, bounded worker pool. |
| `recovery`, `idempotency` | `core/recovery/` | Interrupted execution detection; idempotency keys; UNCERTAIN external operations. |
| `context` | `core/context/context-manager.mjs` | Relevance ranking, secret exclusion, compression to a budget, hashed and expiring context packages. |
| `resources` | `core/resource-manager/resource-manager.mjs` | Usage ledger, cost estimates, soft budget, per-provider concurrency. |
| `missions` | `core/execution/mission-service.mjs` | Agent mission lifecycle and independent verification. |
| `agents`, `bus` | `agents/registry.mjs`, `agents/communication.mjs` | Contracts, lifecycle, matching, typed messages. |
| `ai`, `models`, `aiProviders` | `adapters/ai-providers/` | AI Service, Model Registry, providers. |
| `agentProviders` | `adapters/agent-providers/` | Claude Code, Codex, custom CLI agents. |
| `git`, `gitGuard` | `adapters/git/` | Read-only inspection, worktrees, conflict detection, commit policy, protected branches. |
| `webResearch` | `adapters/research/web-research.mjs` | Web search (SearXNG, Brave) and page fetch, guarded as EXTERNAL per host. |
| `sources`, `knowledge`, `deliverables` | `adapters/research/research.mjs`, `company/knowledge`, `company/deliverables` | Research sources, company memory, versioned deliverables. |
| `orchestrator` | `core/orchestrator/orchestrator.mjs` | init, discover, plan, runTask, runWorkflow, startTask/submitResult (AGENT_FIRST), review. |

## Task states

DRAFT, READY, BLOCKED, RUNNING, REVIEW, COMPLETED, FAILED, CANCELLED. A task stays RUNNING while its result is checked; REVIEW means a decision is awaited (interrupted during its checks, a task goes to REVIEW with its result). COMPLETED requires validation PASS or a recorded human exception. RUNNING requires completed dependencies and an atomic claim. FAILED to READY is limited by `retryPolicy.maxRetries`. `attempts` counts the claims that ran to an end: a run that stops to wait (an approval, the answer to an agent's question, a provider that is not set up) goes BLOCKED and its claim is given back. A refused or revoked approval counts, so a request is not repeated without end.

## Files

Paths are built in `core/paths.mjs`.

Workspace, `.kelvyron/` in the project (`.kelvyron/` for existing projects), not trusted for security decisions: `config.json`, `ACTIVE.md`, `deliverables/<slug>/v<N>.{json,md}`, `reports/`, `knowledge/`, `logs/runtime.jsonl`, `worktrees/`, `workspace-lock/` (projects without git), optional `workflows/` and `agents/` for custom definitions.

Protected, `<KELVYRON_HOME>/projects/<projectId>/` (out of reach of sandboxed agents): `state/` or `state.db`, `audit/audit.jsonl`, `governance/approvals.json`, `governance/config-integrity.json`, `missions/<id>/`, `checkpoints/`, `locks/`, `backups/`, `install-manifest.json`.

