# Implementation status

The configuration format is version 1 (`configVersion` "1"); "2.1", its former name, is still read. Earlier history is in [docs/security-history.md](security-history.md).

Status as of 2026-12-16 for version 0.1.0.

Legend:
- PASS: implemented and covered by a test that was run and passed.
- PARTIAL: implemented, with known gaps listed.
- SKIP: not run, because it needs credentials, an external account or explicit authorization.
- UNKNOWN: implemented but never exercised against the real external system.
- MISSING: not implemented.

Summary (2026-12-17): backend suite 755 tests (`npm test`, Node 24, Linux; all pass); frontend 507 of 507 vitest tests pass; browser end to end (`tests/e2e/web-e2e.mjs`) 17 of 17 steps on 2026-12-14, not run again since; CLI 96 commands. Live runs against real providers are listed per capability below.

## Core runtime

| Capability | Status | Evidence |
| --- | --- | --- |
| CLI (96 commands, exit codes, JSON output) | PASS | tests/acceptance/cli-scenarios.test.mjs, docs/cli-reference.md generated from the command table |
| Persistent state (atomic writes, locks, revisions, checksums) | PASS | tests/unit/state-task-workflow.test.mjs, tests/recovery/recovery.test.mjs (4 concurrent processes) |
| Task engine (dependencies, priorities, lifecycle) | PASS | unit and performance tests |
| Workflow engine (built in and project workflows, sub workflows) | PASS | tests/integration/workflow-execution.test.mjs |
| Validation engine and quality gates | PASS | integration and security tests |
| Adaptive parallelism (default max 5) | PASS | tests/integration/delegation-parallel.test.mjs |
| Delegation and agent contracts (17 agents) | PASS | delegation tests, docs/agent-reference.md |
| Recovery, checkpoints, idempotency | PASS | tests/recovery/recovery.test.mjs |
| Reports (ACTIVE.md and 9 report kinds) | PASS | acceptance tests |
| Read-only HTTP API control center endpoints (workflow definition, mission index and log, deliverables index, detail and content) | PASS | tests/integration/api-control.test.mjs (auth, id validation, size caps, link refusal, redaction, 404s); frontend tests/control-center.test.tsx. Deliverables are derived from the existing versioned deliverable store; nothing is written over HTTP |
| HTTP API write side: web sign-in, approval decisions, missions, SSE | PASS | tests/integration/web-auth.test.mjs, web-events.test.mjs, web-missions.test.mjs (fake agent CLIs under bubblewrap), web-daemon.test.mjs (real approverd process), tests/unit/webauthn.test.mjs; software authenticator, no browser. A real browser and hardware authenticator were not exercised |
| Usage report `GET /usage` | PASS | tests/integration/web-providers-usage.test.mjs, tests/unit/provider-secrets.test.mjs; frontend tests/usage-providers.test.tsx. Ledger rows now carry mission id, cache tokens and provider-reported cost |
| Project settings and agent roles from the web UI (Settings page: mode, language, retries, task timeout, export organization, color, language and evidence; agents on or off) | PASS | tests/integration/web-project-settings.test.mjs (passkey step-up over the exact change, single use, another change or a provider step-up refused, security settings, the interaction model, commands, network destinations and `deliverables.export.requireApproval` refused, an agent at work cannot be turned off, written to the project config as `config set` and `mode set` do, audited `web.settings.changed`); frontend tests/retry-and-settings.test.tsx (the change checked in the page before the passkey prompt) |
| Provider keys and settings from the web UI | PASS | tests/integration/web-providers-usage.test.mjs (step-up per change, 0600 store, write-only, no key in any response, log, audit, state or config file, AGENT_FIRST and agent-session refusal), web-daemon.test.mjs (daemon-verified), web-events.test.mjs (store unreadable from a mission sandbox). No real provider was called with a stored key |
| Visible AI task runs: execution records, attempts, SSE `execution.*`, `GET /executions[/{id}]`, cancel through AbortController | PASS | tests/integration/task-executions.test.mjs (attempt reporting, invalid output then fallback, cancellation back to READY, cross-process cancel refused, INTERRUPTED view), web-task-runs.test.mjs (over HTTP: live progress by SSE, detail and list, cancel needs session, CSRF and intent, audit); frontend tests/c217-task-runs.test.tsx. Scripted provider only: no live model was called |
| Agent-backed analysis and planning (`providers.ai.useAgentsForAnalysis`) | PASS (mocked) | tests/integration/task-executions.test.mjs with the fake Claude Code CLI under bubblewrap: approval first, then a COLLECTED read-only mission validated against the work schema; invalid output and attempted writes fail; logged-out agent falls back in auto and blocks in always. Not run against the real Claude Code or Codex CLIs |
| Start control with the precise reason: `startability` in the task detail, 409 `NOT_STARTABLE` on `POST /tasks/{id}/run`, AI and gate tasks startable from the web | PASS | tests/integration/task-executions.test.mjs (codes), web-task-runs.test.mjs (409 with blocking tasks, CLI_ONLY, retry); frontend tests/c217-task-runs.test.tsx (disabled button described by the reason, blocking task and approval links, refused start, retry, read-only token) |
| Retry of a failed task where it is reported (Home, an objective), as on its ticket | PASS | same request as the task panel (`POST /tasks/{id}/run`, retry within the budget, 409 `NOT_STARTABLE` with the reason otherwise): web-task-runs.test.mjs; frontend tests/retry-and-settings.test.tsx |
| Deliverable documents generated from the web UI (PDF or HTML, draft when not approved) | PASS | tests/integration/web-deliverable-export.test.mjs, deliverable-publish.test.mjs; frontend tests/deliverable-approve-selftest.test.tsx. PDF printing needs a local Chrome or Chromium |
| Deliverable version approved from the web UI (passkey over the version and the SHA-256 of its content) | PASS (in-process approver mode) | tests/integration/web-deliverable-approval.test.mjs; with the separate approver identity a deliverable is approved in a terminal (`APPROVE_ON_CLI`) |
| Isolation self-test (`kelvyron doctor`, Security page) recorded for 7 days | PASS | tests/integration/isolation-self-test.test.mjs (7 tests, the doctor test needs bubblewrap), web-deliverable-approval.test.mjs (from the web, refused in an agent session, one at a time) |
| Details of a decision gate in its approval (work reviewed, its deliverables, what approving starts) | PASS | tests/integration/api-approval-subject.test.mjs; frontend tests/approval-subject.test.tsx. Checked on the generic-plan workflow only |
| Web UI sign-in, decision dialog, mission console, usage page, provider configuration | PASS | frontend tests/web-ui.test.tsx, tests/usage-providers.test.tsx, tests/http-adapter.test.ts (jsdom, fake authenticator) |
| Web decisions need the approver daemon by default; sealed in-process passkey store | PASS | tests/security/remediation-c216.test.mjs (read-only default with install steps, injected passkey or TOTP secret detected, lock after restart, passphrase reseal, opt-in unlock; the documented residual, a same-user passphrase-hash swap, is shown to still win); frontend tests/c216-security.test.tsx |
| Provider key custody: daemon-held keys with logged, rate-limited releases; in-process AES-256-GCM under a keyring wrapping key, plaintext fallback with a warning, migration | PASS | tests/security/remediation-c216-daemon.test.mjs (real approverd process), remediation-c216.test.mjs (fake secret-tool on PATH, never the real keyring). No real provider was called with a stored key (manual checklist in docs/security.md) |
| Persisted web sessions and sign-in limiter | PASS | tests/security/remediation-c216.test.mjs (restart survival, idle and absolute expiry after restart, logout and epoch revocation stay final, tampered or planted session file rejected, lockout survives) |
| Browser end to end (outside npm test) | PASS | tests/e2e/web-e2e.mjs: headless Chrome 158 via CDP, virtual CTAP2 authenticator, real serve plus approverd (same user, test setting), fake agent; 17 of 17 steps on 2026-12-14 (two projects: the project switcher opened in the browser, the second project chosen, its reads checked; the usage of every project; the session cookie removed: the approvals page gives way to sign-in with nothing shown, and signing in brings it back). A hardware security key was not exercised (manual checklist in docs/security.md) |
| Agent questions answered by the person (web and CLI) | PASS (mocked) | tests/integration/agent-questions.test.mjs with the fake Claude Code CLI under bubblewrap: the agent asks instead of guessing, the task waits BLOCKED with the question (task detail, attention item `question`, startability `QUESTION`, start refused), the answer from a signed-in web session (bearer refused, plain text only) needs its own agent.execute approval first, then resumes the same agent session in a new mission and the task completes after validation; `kelvyron task answer` refused inside an agent session; frontend tests/agent-question.test.tsx. A running agent is not interrupted to ask (the question ends its mission). Whether a real model asks when it should has not been assessed |
| Several projects in one web UI | PASS | tests/integration/multi-project.test.mjs: registry checks (forged, linked, foreign entries ignored), per-request project id, step-ups bound to their project, an autopilot per project, a server without a project (`serve --no-project`, the installer's default) answering only sign-in, session, list of projects, its own audit and the usage of every project; cached project rows; live list (`projects.changed`). tests/integration/projects-forget.test.mjs (`kelvyron projects forget` and `remember`, autopilot retired, nothing deleted, refused in agent sessions). Frontend tests/multi-project.test.tsx (addresses `/p/<id>/`, switcher, waiting elsewhere badge and notifications, Server log page) |
| Usage of every project (`GET /usage?scope=all`, root Usage page) | PASS | tests/integration/multi-project.test.mjs (totals add up, one group and one budget per project, projectless server), frontend tests/usage-providers.test.tsx |
| "Let the agents decide" without an API key (critic and author as read-only agent missions) | PASS (mocked), PARTIAL live | tests/integration/autonomy-agents.test.mjs with the fake CLIs under bubblewrap: choice of the agent provider (the other one than the author's; an API key or "never" keeps the AI layer), gate agreed through a read-only Codex mission on a grant derived from the mandate, an answer outside the schema retried once then escalated, agent text made one line in approvals. Live 2026-12-17 (disposable todo-md project, Claude Code and Codex subscriptions, no API key): Codex as critic asked for changes and Claude Code revised the plan, twice; end to end the same day (todo-md, run COMPLETED, 34 of 34 project tests pass): the plan gate was approved by Codex alone in one run; in the complete run Codex and Claude Code still disagreed after 2 revisions and the plan went to the person (the test script), then the delivered work was accepted by the agents (critic Claude Code, `decidedBy: agents`) |
| Objective delivered end to end by Claude Code and Codex (live) | PASS | 2026-12-17, disposable project todo-md (Node CLI, tests, README, guide): plan, implementation, tests and documentation by Claude Code, code review by Codex (nested sandbox, `security.sandbox.bwrapPath`), fixes by Claude Code; 34 of 34 project tests pass, run COMPLETED, 3 deliverables exported as PDF. The gates and the review of executable files were decided by the test script standing in for the person. Writing missions used their scratch directory (`.kelvyron-scratch/`, removed after each). Found and fixed on the way: no place for sample data (scratch directory), documentation typed read-only, scratch files in the project, review findings missing from the fix task, test criteria not verifiable, breakdown without its task list, control characters in an agreed gate, raw line breaks in a result block |
| Technology choices in the plan, decided by the person even under a mandate | PASS | tests/integration/technology-choices.test.mjs (validation, the planning mission template, the deliverable and PDF section, the approval request, the context of the tasks, escalation under a mandate, a revision that changes the list, a plan without technology still decided by the agents). Not run live. |
| Request changes on delivered work, mandate from a terminal, readable mission pages | PASS | tests/integration/autonomy.test.mjs (the ticked tasks are redone with the comment, then acceptance again; a mandate granted in a terminal starts its objective), frontend tests/web-ui.test.tsx (result card instead of raw JSON, provider events as sentences) |
| Load testing | PASS | `npm run test:load` (scripts/perf.mjs): 2000 tasks created in 1.5 s, 199 dependencies in 14.3 s, ready() in 14 ms, 150 AI tasks (scripted provider) in 13.7 s (11 tasks/s), 5000 audit entries in 3.4 s, 8 processes x 100 locked updates with no lost update |
| Endurance (soak) testing | PASS | `node --expose-gc scripts/perf.mjs soak 120`: 2 minutes, 47 workflow cycles, 517 tasks, no errors, no leftover locks, audit chain valid, heap growth 1.7 MB between halves. The 300 second `npm run test:soak` default has not been run |
| Large state scalability | PASS on SQLite, PARTIAL on file | with 2000 tasks a dependency change takes about 1.3 ms on SQLite and about 64 ms on file storage (each file write rewrites the whole collection). Load test on SQLite: 199 dependencies in 0.56 s (14.3 s on file), 150 AI tasks in 6.6 s (22.6 tasks/s). Soak on SQLite, 2 minutes: 100 cycles, 1100 tasks, no errors, no leftover locks, audit valid, heap growth 4.2 MB between halves |
| Default backend | PASS | new projects get SQLite on Node 22.5 or newer (file storage otherwise), pinned in config at init (checked again 2026-12-14: a fresh `kelvyron init` reports `Backend: sqlite` and writes `"backend": "sqlite"`); projects with JSON state stay on file storage until `kelvyron storage migrate --to sqlite` (sqlite-storage test) |
| Migration from SQLite back to file storage | PASS | file to SQLite, back to file, then SQLite again; stale copies moved to a backup folder, work done in between preserved (sqlite-storage test) |
| SQLite storage | PASS | tests/integration/sqlite-storage.test.mjs: incremental writes, rollback on invalid record, tamper detection, checkpoint restore, 6 processes x 40 updates, CLI migration from file storage |
| PostgreSQL storage | MISSING | not implemented |

## Governance and security

| Capability | Status | Evidence |
| --- | --- | --- |
| Execution classes and operation catalog (unknown is SENSITIVE) | PASS | tests/security/p0-governance.test.mjs |
| Signed approvals, trusted channel, agent sessions cannot approve | PASS | p0-governance tests |
| Hash chained audit log, tamper detection | PASS | p0-governance tests |
| Keyed audit log (per-entry HMAC, signed head against truncation) | PASS | p0-governance tests |
| Agent trust boundary: bubblewrap sandbox for every mission, protected data outside the workspace, approval broker | PASS | tests/security/agent-boundary.test.mjs: a hostile agent under real isolation, 35 attacks, positive control outside the sandbox. LIVE with Claude Code (mission, continuation, guard hook through the broker) |
| Approvals bound to task and mission context | PASS | agent-boundary tests (other task, other target, other action, reuse, expiry) |
| Project config integrity for executable settings | PASS | agent-boundary tests |
| Legacy layout relocation (`kelvyron security relocate`) | PASS | agent-boundary tests, temporary projects only; not run on any real project |
| Codex missions inside the agent sandbox | PASS (LIVE 2026-12-13, with the dedicated AppArmor profile installed and `security.sandbox.bwrapPath` set) | Self-test PASS, nesting probe PASS, Codex commands ran inside its own `workspace-write` sandbox nested in KELVYRON's. Without the profile (or on a host where the probe fails) the mission still fails closed with an explicit reason (verified live 2026-12-12). Mocked: tests/security/codex-nested-sandbox.test.mjs. See docs/security.md, "Codex nested sandbox (dedicated AppArmor profile)" |
| Workspace-derived execution (quality gates, detected tests) sandboxed, never on the host | PASS | tests/security/remediation.test.mjs (configured gate and detected `npm test` through runTask) |
| Network namespace, host sockets masked, controlled egress proxy | PASS | remediation tests (Docker socket, system bus, X11, abstract socket, localhost, host socket, direct TCP and DNS, proxy refusals), self-test (22 probes) |
| Private provider home; real provider directories unreachable | PASS | remediation tests |
| Sensitive workspace configuration changes force REVIEW | PASS | remediation tests |
| Home credentials unreachable, minimal credential injection | PASS | remediation tests; Claude Code token injection verified LIVE |
| Environment allowlist | PASS | remediation tests |
| Read-only reviews enforced by the operating system | PASS | remediation tests (11 write techniques) and agent-providers tests |
| Concurrent missions: serialization or worktree isolation | PASS | remediation tests (non-git serialization, worktree isolation, approvals, cancellation); across KELVYRON homes: remediation-c215 tests |
| Relocation without links or special files | PASS | remediation tests |
| Approval field validation and quoted prompt | PASS | remediation tests |
| Broker uses task-bound approvals only | PASS | remediation tests |
| Self-test covers the real boundary, missing probe fails | PASS | agent-boundary tests and every mission start |
| Agent-reported versus verified; missing verdict is a conflict | PARTIAL | KELVYRON verifies itself the criteria it can check, whatever the agent reported: `<path> exists`, `<path> contains "<text>"` (read inside the workspace, no link followed, never echoed) and `` `<command>` passes `` (run in the validation sandbox on a disposable copy, fail closed); tests/security/verified-criteria.test.mjs (parsing, confinement, a real mission where the agent says met and KELVYRON finds otherwise). Criteria written in free text remain AGENT_REPORTED |
| Closed tasks cannot be continued; validation marked stale | PASS | agent-providers and live tests |
| Interrupted AUTHORIZED, VALIDATED and RUNNING missions recovered | PASS | remediation tests |
| Workspace config cannot choose destinations or credential variables; untrusted file ignored | PASS | tests/security/remediation-c2.test.mjs (audit PoC with a listener and a synthetic secret, redirects, URL forms) |
| Approver passphrase; no self-grant through a fake terminal; high-risk grants disabled in AGENT_FIRST | PASS (same-user limit remains) | remediation-c2 tests through script(1) |
| Inter-process workspace and task locks | PASS | remediation-c2 multi-process tests (8 racing processes, SIGKILL, pid reuse, aliases) |
| Workspace writer lock: writing missions serialized across KELVYRON processes whatever their KELVYRON_HOME or lock directory (lock in `.git`, the worktree git dir, or, for a workspace without git, always `.kelvyron/workspace-lock`, read-only in the sandbox; verifiable-death reaping, owner-only release, links refused, bounded wait then CONFLICT, audited) | PASS (mocked fixture agent, real bubblewrap; no network filesystem tested) | tests/security/remediation-c215.test.mjs (10 tests: two runtimes and two separate processes with different homes running complete missions, 6 racing processes per workspace kind, SIGKILL, pid reuse, reboot, other-host max age, live lock never stolen, links, worktrees in parallel, sandbox attacks). Residual: hosts sharing a network filesystem cannot verify each other's liveness (docs/security.md, limits) |
| Structural socket masking, uncached scan of bound trees | PARTIAL | real sandbox tests; late sockets inside the workspace remain reachable (documented) |
| Integrity manifest with ctime, extended review classification | PASS | remediation-c2 tests |
| Interactive sessions with full supervision | PASS (fixture), UNKNOWN live | real sandbox tests with an interactive fixture; no real provider session run |
| Codex credential without refresh token | PASS (copy and LIVE Codex behavior, 2026-12-13) | The refresh token is emptied, not deleted (Codex 0.177.3 refuses an auth.json without the field and reported "Not logged in"); fail closed if the value survives in the copy; user file never written. remediation-c2 tests and tests/security/codex-chatgpt-auth.test.mjs with a synthetic auth.json |
| Audit head mandatory, no silent key regeneration | PASS | remediation-c2 tests |
| Allow-list address validation | PASS | remediation-c2 tests (incl. DNS answers) |
| Safe worktree path | PASS | remediation-c2 tests |
| One environment passthrough policy | PASS | remediation-c2 tests (real sandbox) |
| Untrusted project config cannot pick host commands (allowlist, custom providers) | PASS | remediation-c22, audit-c2-fixes |
| init never trusts a pre-existing config; trust bound to the reviewed digest | PASS | remediation-c22 |
| Research address policy, no env proxy, special-purpose ranges | PASS | remediation-c22, audit-c2-fixes |
| Audit anchor outside the audit directory (rollback, replay, cross-project, latch) | PARTIAL: holds against sandboxed agents and audit-directory rollback, not against an unconfined same-user process | remediation-c22 |
| Crash-consistent audit append and acknowledged recovery | PASS | remediation-c22 |
| Separate system identity for the approval service | PARTIAL | implemented (opt-in daemon mode: a new installation runs `kelvyron-approverd` as the system user `kelvyron-approver`, group `kelvyron-approval`; an identity installed before the rename keeps its `bootstrap-approver` names; scripts/install-approver-identity.sh run by you as root, see docs/security.md "Separate approver identity"). The reference host runs the identity installed before the rename (checked 2026-12-14: user `bootstrap-approver` present, service `bootstrap-approverd` active and enabled, socket directory `/run/bootstrap-approver` owned by `bootstrap-approver:bootstrap-approval`, 0750). The automated tests run the daemon as the same user (`insecureAllowSameUid`, tests/integration/web-daemon.test.mjs, remediation-c216-daemon.test.mjs); the separate-user path is not exercised by the suite |
| Secret redaction (logs, reports, agent output) | PASS | security tests |
| Authority hierarchy | PASS | security tests |
| Git adapter, Git Guard, commit message policy | PASS | tests/security/hooks-git.test.mjs |
| Branch conflict detection without touching the working tree | PASS | hooks-git test |
| Git hooks (pre-commit, commit-msg, pre-push) | PARTIAL | tested; a user can always bypass them with git options |
| Claude Code PreToolUse guard hook | PASS | recorded inputs in the suite, and LIVE: a real Claude Code session was blocked from `git push` and the denial was audited (tests/live/claude-code.live.mjs) |
| Mission reliability: normalized scope matching, sandbox-only verification tools and KELVYRON-run task `testCommand`, BUDGET_EXCEEDED on provider soft-cap overrun with continuation and workflow stop, wildcard env passthrough closed for secret-like and CLAUDE_CODE_* names | PASS (mocked provider; not verified live) | tests/security/remediation-c214-mission.test.mjs, docs/security.md (mission reliability) |

## Providers

| Provider | Status | Evidence |
| --- | --- | --- |
| Ollama (local AI) | PASS | tests/live/ollama.live.mjs ran: schema failure on the primary model, fallback model completed, validation PASS |
| Scripted test provider | PASS | unit and acceptance tests |
| Anthropic API | UNKNOWN | implemented, no key available, never called |
| OpenAI API | UNKNOWN | implemented, no key available, never called |
| Gemini API | UNKNOWN | implemented, no key available, never called |
| xAI API (Grok) | PARTIAL | implemented 2026-12-14 on the OpenAI compatible adapter; fake server tests pass (tests/unit/xai-provider.test.mjs, 8 tests); live test tests/live/xai.live.mjs written, not run yet (waiting for a key) |
| Claude Code agent missions | PASS (LIVE, with /home, /opt, /var, /snap masked) | mocked: tests/integration/agent-providers.test.mjs; LIVE inside the current sandbox (network namespace, egress proxy, private home, access token only): mission, live events, session continuation, guard hook |
| Codex agent missions | PASS (LIVE 2026-12-13, ChatGPT login, inside the current sandbox with the dedicated bwrap) | mocked tests pass; LIVE (tests/live/codex.live.mjs): mission COLLECTED, task REVIEW, validation PASS, 14 JSONL events, result block present, observed changes equal claimed; continuation `codex exec resume` COLLECTED on the same session. Egress used: chatgpt.com only (ab.chatgpt.com and *.oaiusercontent.com denied, not needed). Requires the dedicated AppArmor profile on hosts that restrict user namespaces; without it, fails closed with PERMISSION_DENIED |
| Cross-provider review workflow | PASS | mocked (agreement and conflict escalation) PASS; 2026-12-17 live, a real disagreement: Claude Code implemented an import command that overwrote TODO.md, Codex requested changes (medium: unhandled read errors), consolidation escalated the conflict (review-verdict), nothing was applied, and the decision was taken by the test script standing in for the person; an earlier live run had escalated two false "criterion-not-assessed" conflicts because Codex wrote the criteria in French (fixed, covered by mocked tests); 2026-12-17 live, a Codex review of a Claude Code change got the project tests run by KELVYRON before it (`npm test` PASS in the validation sandbox), approved and cited them as run by KELVYRON (its own `node --test` still fails on the read-only `/tmp`); agreement live too (xreview-1: Claude Code implemented, Codex approved, run COMPLETED) |
| Interactive agent sessions | UNKNOWN | `kelvyron mission interactive` implemented; needs a terminal, not tested automatically |
| Codex native hooks | MISSING (deliberately) | checked on codex-cli 0.177.3 (2026-12-14): `hooks.json` with `PreToolUse`, `PermissionRequest` and other events, feature `hooks` stable; a hook runs only once its hash is recorded as trusted in `config.toml` (internal, undocumented `trusted_hash` format) or with `--dangerously-bypass-hook-trust`, which would also run unchecked any project hook an agent wrote. Neither is used; Codex missions rely on its sandbox, the KELVYRON sandbox and post-run verification (docs/security.md) |
| Claude Agent SDK / Codex SDK | NOT_APPLICABLE | not installed; KELVYRON uses the CLI protocols directly |
| Generic command agent provider | PASS | tests/integration/agent-mission.test.mjs (incl. timeout and cancellation) |
| Web research (fetch, SearXNG and Brave search) | PASS | tests/integration/web-research.test.mjs against a local server: approval per host, private address blocking, redirect, type, size and timeout limits, automatic gathering for research tasks |
| Web research against the real internet | UNKNOWN | not run: it needs a search provider and your approval for outbound requests |

## Company OS and STARTUP_MODE

| Capability | Status | Evidence |
| --- | --- | --- |
| Startup launch workflow (36 tasks, 7 decision gates) | PASS | tests/acceptance/startup.test.mjs. Live 2026-12-18 (French project, todo-md support offer, Claude Code without an API key): COMPLETED in 20 minutes, 31 French deliverables (about 55 000 words, no em dash, no finding marked verified or sourced since no research source was configured), the 7 gates decided by the test script standing in for the person. A first run blocked at its first research step without an API key (fixed: research runs as an agent mission) |
| Evidence levels and source checking | PASS | startup acceptance tests |
| Company OS optional outside STARTUP_MODE | PASS | workflow-execution test |
| Domain workflows (marketing, sales, finance, customer success, operations) | PASS | definitions load and marketing planning is tested; the startup workflow runs them as sub workflows with the scripted provider. Live 2026-12-17 and 2026-12-18, each run once by Claude Code in a French project (todo-md support offer): COMPLETED, 9 French deliverables of about 1 800 to 3 000 words, exported as PDF, no em dash; figures given as assumptions or estimates with their evidence level, unknowns stated (conversion rates, market size). The quality was read by Claude (the operator), not by a person |

## Installation and migration

| Capability | Status | Evidence |
| --- | --- | --- |
| Non destructive installer (merge, backup, manifest, rollback) | PASS | tests/integration/installer-migration.test.mjs |
| Migration from the pre-release format (`configVersion` "2.0") to the current format ("1"): dry run, apply with approval, rollback | PASS | installer-migration tests |
| Install into the user's real ~/.claude configuration | SKIP | not performed; tests use temporary homes |
| Host installer (`scripts/install.mjs`): system check first, launcher, user service without a project | PASS | tests/integration/install-script.test.mjs (Linux setup, service `serve --no-project` by default, macOS: says first that agent missions and the service do not work and sets up the rest, Windows outside WSL2: stops before changing anything, `--check` changes nothing, refused inside an agent session). Run for real only by you (it restarts the service) |
| Supported systems | PARTIAL | Linux: full (sandbox with bubblewrap). WSL2: as Linux. macOS: CLI, web UI and AI providers, no agent missions (no sandbox) and no service. Windows outside WSL2: not supported, the installer stops. Only Linux is exercised by the suite; docs/installation.md |
