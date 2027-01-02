# Frontend API contract

Status: implemented. `kelvyron serve` (`runtime/api/server.mjs`, node:http, no dependencies) serves every read endpoint below and a write side (`runtime/api/web-layer.mjs`): web sign-in (passkeys, optional TOTP), approval decisions confirmed by a passkey, missions and task runs (start, follow-up, cancel), answers to agent questions, objectives and the autopilot of a run, provider keys and settings confirmed by a passkey per change, the usage report (`GET /usage`) and the authenticated SSE stream. The bearer token stays read-only. Security design: docs/security.md, "Web authentication and decisions". Tests: the `api-*` and `web-*` files of `tests/integration/` (with `multi-project`, `agent-questions`, `task-executions` and `autopilot`), plus `tests/unit/webauthn.test.mjs` and `tests/unit/provider-secrets.test.mjs`.

## Implementation status

| Item | Status |
| --- | --- |
| GET /health (no auth, returns only `{"status":"ok"}`) | Implemented (addition to the contract) |
| All read endpoints listed below | Implemented |
| GET /session | Implemented: a signed-in human session (`kind: "human"`, `method`, `canDecide`, expiries, `csrfToken`), else the bearer token context (`principal: "local-token"`, `kind: "token"`, `canDecide: false`) |
| Web sign-in (`/auth/*`) | Implemented: passkeys (WebAuthn, user verification required), first passkey enrolled with a one-time CLI code plus the approver passphrase, opt-in TOTP plus passphrase |
| POST /approvals/{id}/decision | Implemented: human session plus a passkey assertion over the exact decision (`/decision/options` first). The bearer token gets 401 `SESSION_REQUIRED`. `capabilities.approvalDecisions` is false when `security.web.decisions` is false (403 `DECISIONS_DISABLED`), and in the in-process approver mode unless `security.web.allowInProcessDecisions` is true (403 `APPROVER_DAEMON_REQUIRED`, `capabilities.approverDaemonRequired: true`) |
| POST /tasks/{id}/run, /missions/{id}/messages, /missions/{id}/cancel, GET /missions/{id} | Implemented, human session only for the POSTs. `run` also starts AI and gate tasks and answers 409 `NOT_STARTABLE` with a structured reason |
| Task runs of the AI executor: GET /executions, GET /executions/{id}, POST /executions/{id}/cancel, `startability`, `executionPlan` and `executions` in GET /tasks/{id}, SSE `execution.*` | Implemented. `capabilities.taskRuns`, `capabilities.executionCancel` |
| GET /events (SSE) | Implemented: bearer or session, bounded, redacted |
| GET /usage | Implemented: tokens and money per day, provider, project, task, mission or model, with budgets and alerts. `capabilities.usage`. `scope=all` adds up every project the server knows |
| GET /providers/settings, POST /providers/config[/options] | Implemented: provider key state (never a key) and editable settings; changes need a human session plus a passkey per change. `capabilities.providerConfig`; key changes are refused with 403 `APPROVER_DAEMON_REQUIRED` in the in-process mode without the opt-in |
| GET /settings, POST /settings[/options] | Implemented: the project settings of the Settings page (mode, language, retries, task timeout, export organization, color, language and evidence) and which agent roles are on; changes need a human session plus a passkey per change. `capabilities.projectSettings`. Security settings, commands, network destinations and the interaction model are not offered |
| Answering a question asked by an agent | Implemented: an agent that cannot go on without a person's decision stops and asks (`question` in its result block); the task waits, BLOCKED, and `POST /tasks/{id}/answer` resumes the same agent session with the answer. `capabilities.agentQuestions` is true. A running agent cannot be interrupted or sent a message while it runs: it stops and asks |
| Built web UI | Served by `kelvyron serve` from `frontend/dist` when it exists (strict CSP header, SPA fallback, no token in the browser) |

### Security measures of the implemented server

- Binds to a loopback address only (127.0.0.1 by default). There is no remote mode: non-loopback addresses are always refused. Refused inside an agent session.
- Bearer token: 32 random bytes generated at each start, written to `$KELVYRON_HOME/api/token` (0600, directory 0700, refused if the directory is a link or owned by another user), never printed or logged, removed on shutdown. Compared in constant time (SHA-256 of both sides, then `timingSafeEqual`). Every read endpoint except `/health` and `/auth/status` requires it or a signed-in web session (401 otherwise); it never authorizes a write.
- In live mode the Vite dev proxy adds the header from `KELVYRON_API_TOKEN` server side, so the browser never sees the token.
- DNS rebinding: the `Host` header must be `localhost`, `127.0.0.1` or `[::1]` (any port), otherwise 421. A browser `Origin`, when present, must be loopback too (403). No CORS headers are ever sent.
- Read endpoints: GET and HEAD only (405 with `Allow`); request bodies refused (413). Write endpoints: see "Command endpoints" (POST, JSON body at most 16 KiB); headers capped at 32 KiB (431 `HEADERS_TOO_LARGE` beyond; on localhost the cookies of every local app come with each request); request timeout 10 s, header timeout 3 s, idle sockets closed after 5 s (an action of a signed-in person may run up to 180 s); 4 requests processed at once (503 beyond). Connections: only a client that has presented the token keeps a connection alive (every unauthenticated response carries `Connection: close`); past 64 open connections the oldest one without the token is evicted (hard cap 256).
- Headers: `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, CORP and COOP same-origin.
- Errors are JSON `{ "error": { "code", "message" } }`, with no stack trace; messages are redacted and the KELVYRON home path is replaced by `$KELVYRON_HOME`.
- Read models copy whitelisted fields only (no task inputs or results, no approval signatures, no audit hashes or MACs, no key material, approver hash or salt, tokens or environment values), and every response goes through the CLI redaction (`redact`). Workspace text is returned as data.
- Read endpoints never write project state, never run a provider check, network probe or provider binary, and never approve or execute anything; only the write side does, through the same runtime services and audit as the CLI. Workflow run status is recomputed without persisting it. Provider availability comes from configuration presence and the result stored by the last check (`POST /providers/check` or `kelvyron provider check`); `auth` is `AUTHENTICATED` only when that check succeeded for a remote AI provider, or when the agent CLI confirmed its login.
- Hostile state files (FIFO, invalid JSON) produce a JSON error through the bounded readers, never a hang.

Typed source of truth on the frontend side: `frontend/src/types/domain.ts`, `frontend/src/types/events.ts`, `frontend/src/services/api/adapter.ts`, `frontend/src/services/api/mappers.ts`.

## Principles

- The server is a thin read model and command boundary over the existing runtime core (state manager, task engine, workflow engine, approval broker, audit log). No orchestration logic in the HTTP layer and none in the browser.
- The frontend is never a privileged alternative to the CLI. Anything the browser can trigger must go through the same authorization and audit path as the CLI.
- Same origin only. Base path `/api/v1`. JSON only (`Content-Type: application/json`).
- Unknown or unverified values are reported as `UNKNOWN`, never as a positive state.
- Responses never contain credentials, API keys, tokens, key files, or raw environment values.

## Authentication model

Two principals:

- **Bearer token** (read-only, programmatic and dev proxy): `Authorization: Bearer` with the token from `$KELVYRON_HOME/api/token`. Authorizes every GET, never a write.
- **Human web session**: created by a passkey sign-in (or the opt-in TOTP fallback). Cookie `kelvyron_session` (`__Host-kelvyron_session` with `security.web.secureCookies` behind HTTPS): 256 random bits, only its SHA-256 kept server side, `HttpOnly`, `SameSite=Strict`, `Path=/`, idle timeout 15 minutes, absolute lifetime 8 hours, a new id at every sign-in (no fixation), at most 8 sessions, ended by sign-out, by `kelvyron web sessions revoke`, by revoking a passkey or disabling TOTP. Sessions survive a restart of the server: only the SHA-256 of each session id is kept in `<KELVYRON_HOME>/web/sessions.json` (0600, with an HMAC under `<KELVYRON_HOME>/keys/web-session.key`; a file that fails the check is ignored and every session ends). Two copies of the cookie in one request count as none.
- **CSRF**: the session view carries `csrfToken` (HMAC of the session id under a key derived from the persistent web session key, so it stays valid across a restart); it is also set as the readable cookie `kelvyron_csrf`. Every session POST must send `X-CSRF-Token` equal to both. Plus an exact `Origin` from the allowed list (default `http://localhost:PORT` and `http://localhost:5173`; `security.web.origins` or `serve --origin`), `Sec-Fetch-Site: same-origin` when the browser sends it, the `X-Kelvyron-Intent` header (`auth`, `approval-decision`, `mission`, `provider-config`, `settings`, `deliverable-export`, `deliverable-approval`, `task-review` or `security-self-test`) and `Content-Type: application/json`.
- `401` means missing or expired session (`SESSION_REQUIRED`) or a refused sign-in or step-up; `403` a refused origin, intent, CSRF token or policy; `429` the sign-in limiter (5 failures in 15 minutes lock sign-in for 15 minutes; 20 attempts per minute), with `Retry-After`.
- Agent sessions cannot obtain a web session: `kelvyron web enroll` refuses agent sessions and non-interactive terminals, enrollment also needs the approver passphrase, and mission sandboxes have no network route to the serve port (separate network namespace).

## Projects (multi-project)

One server shows every project of its KELVYRON home (`runtime/core/projects-registry.mjs`). A request names the project it acts on by its id (the 20 hexadecimal characters of the hash of its folder): the `X-Kelvyron-Project` header on every request, or the `project` query parameter on `GET /events` (a browser opens an event stream without headers). Without it, a request acts on the project the server was started in. A project id the server does not know answers `404 PROJECT_NOT_FOUND`; a folder path is never accepted. Reads, web writes, passkey step-ups (a confirmation prepared in one project is refused in another), the autopilot and the event stream all follow the project named. Sessions, passkeys and the decision window belong to the server, not to a project.

A server started with `kelvyron serve --no-project` has no project of its own. Without a project named, it answers only sign-in (`/auth/*`), `GET /session`, `GET /projects`, its own audit log (`GET /audit`, `GET /audit/integrity`: sign-ins, sign-outs and sessions made outside any project) and its own event stream; anything else answers `400 PROJECT_REQUIRED`. What belongs to the server itself (the global configuration it reads, the audit of sign-ins made without a project) is kept in `<KELVYRON_HOME>/server`, which is never listed as a project. With the periodic pass on (the default of `kelvyron serve`), every project has its autopilot from the start; a project registered later gets it within a minute.

`GET /projects` lists every known project, the server's own first (none without a project). Each item adds `served` (the folder the server was started in), `current` (the project this request acts on) and `waiting` (pending approvals plus work that needs a person there, or null when it cannot be read) to the fields below. The server keeps each row while nothing changed in that project (its state, approvals and audit files have the same sizes and modification times), for 30 seconds at most, so reading the list at every live event does not open every project each time.

## Read endpoints

List endpoints (`/projects`, `/tasks`, `/workflow-runs`, `/agents`, `/approvals`, `/missions`, `/deliverables`, `/executions`, `/activity`, `/audit`, `/knowledge`, `/tasks/{id}/history`) return the page envelope described in "Pagination". `/providers` (a small fixed set) still returns a bare array. The frontend mapper also accepts a bare array or `{ "items": [...] }` from an older server and treats it as one complete page.

| Method and path | Returns | Source in runtime |
| --- | --- | --- |
| GET /runtime/status | RuntimeStatus | runtime.mjs, config, storage status |
| GET /session | Session | web session store |
| GET /projects | Project[] | state manager, discovery classifier |
| GET /agents | Agent[] | runtime/agents registry plus task assignments |
| GET /tasks | Task[] | task engine (task.schema.json plus `projectId`) |
| GET /workflow-runs | WorkflowRun[] | workflow engine runs, stages derived from definitions; `objective` is what the person asked for (`kelvyron plan "objective"`, at most 2000 characters, paths under the home directory shown from ~), or the definition's description when none was given |
| GET /providers | Provider[] | provider list and last provider check, without secrets. `login` is `{ endsAt, command }` for an agent CLI whose login has a known end, as of the last check, else null. `limitations` holds the reason given by a check that found the provider unusable. `checkedAt` is the time of the last check (null: never checked, the status then stays `UNKNOWN` and the interface says "Not checked"). `lastSuccessAt` and `lastFailureAt` are the last recorded call or mission per outcome, from the usage ledger: history only, they never change `availability` or `auth` |
| GET /approvals | Approval[] | approval engine (approval.schema.json plus `taskId`, `context`, `auditRef`, `decidedBy`) |
| GET /security/report | SecurityReport | sandbox self-test, doctor, audit verify |
| GET /activity | ActivityEvent[] | keyed audit log, mapped to display events |
| GET /audit | AuditEntry[] (paged) | the audit log itself, see "Visible governance" |
| GET /audit/integrity | AuditIntegrity | the chain check of `kelvyron audit verify` |
| GET /knowledge | KnowledgeEntry[] (paged) | decisions and operational memory (company/knowledge) |
| GET /policies | PolicySet | Execution Guard classes and operations (runtime/security/classification.mjs), global pre-authorizations |
| GET /attention | AttentionSummary | approval engine (every pending approval), failed checks of the security report, and other work waiting for a person (retry policy, docs/autopilot.md) |
| GET /tasks/{id} | TaskDetail | task engine, approvals, missions, deliverables |
| GET /tasks/{id}/history | TaskHistoryItem[] (paged) | task state transitions plus audit entries naming the task |
| GET /tasks/graph | TaskGraph | task engine dependencies |
| GET /workflows/{id}/definition | WorkflowDefinition | workflow engine definitions (builtin, company, workspace) |
| GET /missions | Mission[] (paged) | mission records |
| GET /missions/{id}/log | ExecutionLog | normalized mission event log (events.jsonl) |
| GET /deliverables | DeliverableRecord[] (paged) | deliverable store, versions grouped by slug |
| GET /deliverables/{id} | DeliverableRecord | deliverable store |
| GET /deliverables/{id}/versions/{n}/content | DeliverableContent | rendered Markdown of one version in the workspace store |
| GET /deliverables/{id}/versions/{n}/exports/{name} | file (PDF or HTML, attachment) | a publication export recorded for that version |
| POST /tasks/{id}/change | FileChange | what changed in one file of a result in review (human session), see below |
| POST /tasks/{id}/accept/options | TaskAcceptOptions | prepares the passkey acceptance of a result in review, see below |
| POST /tasks/{id}/accept | TaskReviewResult | accepts that result with a passkey assertion, see below |
| POST /tasks/{id}/send-back | TaskReviewResult | gives the task back to its agent with a comment, see below |
| POST /deliverables/{id}/versions/{n}/export | GeneratedExport | generates the publication export of that version (human session), see below |
| POST /deliverables/{id}/versions/{n}/approve/options | DeliverableApprovalOptions | prepares the passkey approval of that version, see below |
| POST /deliverables/{id}/versions/{n}/approve | ApprovedDeliverable | approves that version with a passkey assertion, see below |
| POST /providers/check | ProviderCheckRun | checks every provider now (human session), see below |
| POST /security/self-test | SelfTestRun | runs the isolation self-test on the runtime host (human session), see below |
| GET /missions/{id} | MissionDetail | mission records |
| GET /usage | UsageReport | usage ledger of the ResourceManager, see "Usage" |
| GET /providers/settings | ProviderSettings | provider registry, last provider check, provider key store (state only), global config |
| GET /settings | ProjectSettings | effective configuration of the project, agent registry, see "Project settings" |
| GET /executions | TaskExecution[] (paged, `?status=RUNNING,...`) | execution records of the AI executor, newest first |
| GET /executions/{id} | TaskExecution | execution record; ids match `exe-[A-Za-z0-9-]{1,80}` (400 otherwise, 404 when unknown) |

## Pagination

Every list endpoint answers:

```
{ "items": [...], "page": { "limit": 100, "nextCursor": "eyJ2Ij...Q.Zm9v...", "total": 2107, "truncated": false, "statusCounts": { "READY": 3, ... } } }
```

- `limit`: optional query parameter, an integer from 1 to 500 (digits only), default 100. Anything else answers 400 `VALIDATION`.
- `cursor`: optional, the `nextCursor` of the previous page. `nextCursor` is null on the last page.
- `status`: optional, on `/tasks`, `/approvals`, `/executions` and `/knowledge` only, a comma separated list of allowlisted statuses (task statuses, `PENDING, APPROVED, REJECTED, REVOKED, CONSUMED, EXPIRED`, `RUNNING, SUCCEEDED, FAILED, CANCELLED, BLOCKED, INTERRUPTED`, or `VERIFIED, UNVERIFIED, DEPRECATED`).
- `run`: optional, on `/activity` and `/audit` only, a workflow run id (letters, digits, `.`, `_`, `:`, `-`, at most 128 characters). The page then holds only the events whose subject (`id`, `taskId`, `runId`, `missionId` or `approvalId`) is that run or one of its tasks, and `total` counts them. The run id is bound into the cursor like a status filter, so a cursor from another run or from the unscoped list answers 400. An unknown run answers an empty page; a malformed one answers 400 `VALIDATION`. The run page and the Control center run sheet use it for their "Execution events" list.
- `type` and `actor`: optional, on `/audit` only. `type` (`[a-z][a-z0-9._-]{0,79}`) keeps that type and its sub-types (`task` keeps `task.*`); `actor` (`[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}`) keeps one actor. `kind`: optional, on `/knowledge` only (`[a-z][a-z-]{0,40}`, for example `strategic-decision`). Like `run`, each is bound into the cursor.
- Unknown or repeated query parameters answer 400 `VALIDATION`. Error messages are fixed strings: the request is never echoed. Authentication, Host and Origin checks run before validation.
- `total`: number of items matching the query across all pages. `statusCounts` (tasks, approvals, executions and knowledge): count per status over the unfiltered list, so filter chips can show complete counts.
- `truncated`: false unless a hard cap made some items unreachable. Only `/activity` and `/audit` have one: they page over the newest 50000 audit entries and says `truncated: true` beyond, instead of dropping entries silently. The former silent caps (2000 items, 300 events) are gone.

Sort orders (total and deterministic, the id breaks ties):

| Endpoint | Order |
| --- | --- |
| /tasks, /missions | newest created first (`createdAt` desc, then `id` desc) |
| /workflow-runs, /executions | newest started first (`startedAt` desc, then `id` desc) |
| /deliverables | most recently updated first (newest version), then `id` desc |
| /agents, /projects | `id` ascending |
| /approvals | `PENDING` first, then newest requested first (`requestedAt` desc, then `id` desc) |
| /activity, /tasks/{id}/history | newest first (`at` desc, then `id` desc) |
| /audit | newest first (position in the chain, `seq` desc) |
| /knowledge | most recently updated first (`updatedAt` desc, then `id` desc) |

Cursor format: `base64url(JSON) "." base64url(HMAC-SHA256, first 16 bytes)`. The JSON is `{ "v": 1, "r": list tag, "f": filter, "k": sort key of the last item }`. The HMAC key is random per server process and held in memory only: there is no server-side paging state, and cursors stop working when the server restarts (the client then reloads from the first page). A cursor is at most 512 characters, its key values at most 200 characters each; a malformed, tampered, foreign (another endpoint, filter, task or server instance) or oversized cursor answers 400 `VALIDATION`. The next page starts strictly after the cursor's key, so a removed item never breaks paging and no item appears twice. Items created during a walk that sort before the cursor (newer tasks, newer events) are not part of that walk; they appear when the list is loaded again from the first page. Clients must treat cursors as opaque.

Items are redacted as before; the `page` block is built by the server and is not passed through redaction (it holds counts and the opaque cursor, whose key values are ids and timestamps).

## Attention summary

`GET /attention` is what Home, the header bell, the sidebar badge and the Approvals "Pending" section use, so paging can never hide a pending approval or a failed check:

```
{ "pendingApprovals": Approval[], "pendingTotal": number, "failedChecks": SecurityCapability[], "failedTotal": number,
  "work": WorkItem[], "workTotal": number, "needsYouTotal": number,
  "truncated": boolean, "limit": 1000, "generatedAt": ISO date }
WorkItem = { kind: "stalled"|"question"|"failed"|"paused"|"stale-approval"|"review"|"retry-scheduled", needsYou: boolean,
  runId: string|null, taskId: string|null, title: string|null, reason: string, since: ISO date|null,
  until: ISO date|null (retry-scheduled: when it runs), command: string (equivalent CLI command), runSpentUsd: number|null }
```

`pendingApprovals` lists every pending approval, newest first, up to 1000; `pendingTotal` is always exact and `truncated` is true when more are pending than listed. `failedChecks` are the `FAIL` capabilities of the security report.

`work` (most urgent first, up to 1000; `workTotal` and `needsYouTotal` exact) is what else waits for a person: a question an agent asked (`question`, its text in `reason`), a failed task that is not retried automatically (with why), a task waiting for a human review, a run whose autopilot was paused (with the reason), an execution running beyond its time limit plus `autopilot.stallGraceMs`, an approval pending for more than `autopilot.staleApprovalHours`. `retry-scheduled` items (`needsYou: false`) are the passing errors KELVYRON retries by itself. `runSpentUsd` is the spend of the item's run so far. A runtime without these fields is read as having no work items.

## Visible governance

Read only, for the Audit, Decisions and Policies pages (Govern group). Nothing here changes the log, the memory or the rules.

```
AuditEntry = { id, seq: number (position in the chain, from 1), at, type, actor, data: string (the entry's data as JSON text,
  redacted, at most 4000 characters, paths under the home directory shown from ~), hash: string|null (first 16 hex), prev: string|null,
  signed: boolean (authenticated with the audit key) }
AuditIntegrity = { valid: boolean, entries: number, reason: string|null, brokenAt: number|null (position, from 1), signed, anchored,
  unauthenticatedLegacyEntries: number, acknowledgedIncidents: number, pendingRecovery: boolean, lastEntryAt: ISO date|null, checkedAt: ISO date }
KnowledgeEntry = { id, kind, statement, status: "VERIFIED"|"UNVERIFIED"|"DEPRECATED", source: "human"|"ai"|"research"|..., by: string|null,
  approvalId: string|null, taskId: string|null, runId: string|null (the task's run), verifiedBy: string|null, version: number,
  createdAt, updatedAt, history: { at, event, by, version }[] (the last 20) }
PolicySet = { unknownClass: "SENSITIVE", neverPreauthorizable: ["DESTRUCTIVE"],
  classes: { class, requiresApproval, description, operations: number }[],
  operations: { action, class, requiresApproval (false when pre-authorized), preAuthorized }[] (sorted by action), preAuthorized: string[] }
```

- `GET /audit/integrity` runs the same check as `kelvyron audit verify` at each call. The interface says "intact" only when `valid` is true; anything else, a missing field included, is shown as a broken or unverified chain.
- A decision is a knowledge entry whose kind ends in `-decision`. Approving a plan records a `strategic-decision` with the approval id; the interface separates decisions from the rest of the memory on that rule. Only `VERIFIED` entries (stated or confirmed by a person) are given to agents as context.
- `GET /policies` reflects the code's catalog: any operation not listed is `SENSITIVE`, and `DESTRUCTIVE` operations can never be pre-authorized. `kelvyron policy list` prints the same table.
- A runtime without these endpoints answers 404 "Unknown endpoint"; the pages then show the error and invent nothing.

## Control center read models

All read-only, behind the bearer token, with the same Host, Origin, Connection, limits and error format as every other endpoint. Ids are validated after one URL decoding and are never echoed (400 `VALIDATION`); unknown ids answer 404 `NOT_FOUND`. Dot segments (`..`, `%2e%2e`) are resolved by URL parsing before routing and never reach an id. Endpoints without paging refuse any query parameter (400). Every body is redacted like the CLI output, and text written by agents or read from the workspace is terminal-safe (control, format and invisible characters become `?`).

- `GET /workflows/{id}/definition` (id `[a-z][a-z0-9-]{0,79}`): `{ id, name, version, description, source, stages: [{ key, title, kind: "SEQUENTIAL"|"PARALLEL", dependsOn, gate, roles, expectedOutputs, purpose }], stagesTotal, truncated }`. At most 500 stages. `source` is a relative label (`builtin/<file>`, `company/workflows/<file>`, or `<workspace folder>/workflows/<file>` where the workspace folder is `.kelvyron` or, for a project registered before the rename, `.kelvyron`), never an absolute path. `roles` is the step's agent, `expectedOutputs` its outputs plus its deliverable name, `purpose` its description.
- `GET /missions`: paged (`limit`, `cursor`, no `status`), newest created first. Items `{ id, taskId, title, status, kind, provider, agentRole, readOnly, isolation, reason, errorClass, events, createdAt, startedAt, updatedAt }`. Objectives, context, working directory, process ids and results are never returned. `status` is `AWAITING_APPROVAL` for a mission that has not started because its agent run is not approved yet; `reason` says so.
- `GET /missions/{id}/log` (id `msn-[A-Za-z0-9-]{1,80}`, query `limit` 1 to 2000, default 500, and `cursor`): `{ missionId, lines: [{ seq, at, stream: "stdout"|"system", level, text }], nextCursor, truncated }`. Lines come from the mission's normalized event log (written redacted by the provider adapters, read without following links): agent messages are `stdout`, tool, session and result events are `system` one-line summaries (tool inputs are not returned). The newest `limit` lines are returned, oldest first; `nextCursor` (an opaque signed cursor bound to the mission) pages towards older lines. `seq` is the byte offset of the line in the log, stable while the log grows. One request reads at most 256 KiB of the log; a line longer than that is skipped and `truncated` is true. Each text is at most 2000 characters. A mission without output answers `lines: []`.
- `GET /deliverables`: paged (`limit`, `cursor`, no `status`), most recently updated first, one item per deliverable.
- `GET /deliverables/{id}` (id `dlv-[A-Za-z0-9-]{1,80}`): `{ id, name, kind: null, status, latestVersion, taskId, taskTitle, workflowRunId, stageKey, projectId, producedBy, missionId, createdAt, updatedAt, versions: [{ version, status, createdAt, producedBy, missionId, summary: null, contentType: "text/markdown", sizeBytes: null, sha256, exports: [{ name, format: "pdf"|"html", draft, sizeBytes, sha256, exportedAt }] }], versionsTotal }`. Versions newest first, at most 100. `exports` lists the publication exports written by `kelvyron deliverable export` for that version (newest first, at most 8; empty when none).
- `GET /deliverables/{id}/versions/{n}/content` (n `[1-9][0-9]{0,5}`): `{ deliverableId, version, contentType: "text/markdown", text, truncated, sizeBytes }`. At most 512 KiB is returned (`truncated: true` beyond, cut on a character boundary). Content with a NUL byte answers 415 `UNSUPPORTED_MEDIA_TYPE`. A missing file answers 404; a file or store that is a link, or a store outside the project, answers 500 `INTEGRITY` without content.
- `GET /deliverables/{id}/versions/{n}/exports/{name}` (name `SLUG-vN[-draft].pdf|html`, no query): the bytes of an export, with `Content-Type: application/pdf` (or `text/html; charset=utf-8`), `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`. Only a name recorded for that version in the protected state is served (another file in `exports/` answers 404). The file is read from `<workspace>/exports/` without following a link, at most 64 MiB, and served only while its sha256 matches the one recorded when it was written: the workspace is writable by agents, so a changed file answers 500 `INTEGRITY` without content, and a missing one 404 (export it again). `HEAD` answers the headers only.

Deliverables model: the runtime stores one record per version (`DeliverableStore`, collection `deliverables`). A deliverable is the group of versions sharing a slug. Its `id` is the id of its first version; every version id of the group is accepted by `GET /deliverables/{id}` and the content endpoint (task detail lists version ids). `stageKey` is the workflow step that created the task, `missionId` comes from the version's recorded evidence when present (else null), `sha256` is the store's hash of the canonical JSON content (not of the Markdown view). Content is the rendered Markdown view `<root>/<workspace folder>/deliverables/<slug>/v<n>.md` (`.kelvyron/`, or `.kelvyron/` for a project registered before the rename): the path is rebuilt from the stored slug (`[a-z0-9-]`, checked) and the version number, must match the stored file name, is confined to the workspace store (no link in any component, store resolved inside the project) and is opened with `O_NOFOLLOW`. The API never writes deliverables.

## Task detail, history and graph

- `GET /tasks/{id}`: `{ task, dependsOn, upstream, upstreamTruncated, blocks, downstream, downstreamTruncated, approvals, missions, missionsTotal, deliverables, comments, commentsTotal, acceptanceCriteriaStatus, intervention, resultSummary, review, personReview, notTracked }`. `personReview` is null unless the task is in REVIEW: `{ why: "SENSITIVE"|"SENT_BACK"|"POLICY"|"UNDECIDED", sensitive: { total, files }, changed: { total, files }, failedChecks, resultSha256, sentBack: { round, text, by, at }[], cannotSendBack }` (at most 50 names per list, `total` is the real number; `resultSha256` names the result that was read; `cannotSendBack` is the reason, or null). `resultSummary` is what the task says it did, in its result (at most 4000 characters), or null: a code task or a review writes no deliverable. `task` is the Task read model plus `validation { status, requirements }`, `maxRetries`, `gate`, `deliverable`, `files` (at most 50), `completedAt`, `blockedReason`. `dependsOn` and `blocks` are direct links; `upstream` and `downstream` are transitive (with `depth`, at most 200 each). A dependency id that names no task is returned with `missing: true`. `approvals` are those bound to the task (`context.taskId`), `missions` the 20 latest (status, provider, kind, failure reason), `deliverables` the deliverable records (name, version, status, producer; never their content). `comments` are the task's comments and decisions `{ id, kind: "comment"|"decision", text, by, at }`, oldest first, at most the 200 newest (`commentsTotal` gives the full count). Comment text is untrusted plain text: it is cleaned of control characters, capped at 2000 characters and redacted when it is written, and clients must render it as text, never as HTML. A decision records what was decided; it is not an approval and grants nothing. `acceptanceCriteriaStatus` has one entry per acceptance criterion `{ index, criterion, status: "PENDING"|"MET"|"NOT_MET", by, at, note }` (0-based `index`; a status recorded for a criterion whose text later changed no longer applies, so it reads `PENDING`). This status is informational and never changes `validation`. `intervention` is `null` unless the task is `BLOCKED` waiting for an approval request; then it is `{ kind: "approval", approvalId, found, status, action, target }` (`found: false` when the id names no stored request). `notTracked` is kept for compatibility and is now an empty list. `report` is what the task was asked to write down (`{ text, truncated }`, or `null`): untrusted agent text, redacted, at most 20 000 characters, to render as text, never as HTML. Task inputs and results are otherwise never returned. Annotations are written only through the CLI (`kelvyron task due`, `kelvyron task comment`, `kelvyron task criterion`), never over HTTP. Each entry of `acceptanceCriteriaStatus` is `{ index, criterion, status, by, at, note, outcome, checked }`: `status` is what `task criterion` marked (`PENDING` when nothing was), `outcome` what the last attempt says of the criterion (`MET`, `NOT_MET`, `NOT_CHECKED` or null), and `checked` is true when KELVYRON verified it itself (a command, a file) rather than the executor reporting it. A client shows the mark when there is one (`by` set, or a `status` other than `PENDING`), else `outcome`. `criteriaSummary` counts criteria that way. `review` is null, or what a review concluded: `{ verdict: 'APPROVE'|'REQUEST_CHANGES'|null, total, findings: { severity, file, issue, recommendation }[] }` (at most 30 findings, redacted and cut; `total` counts them all).
- The task detail also has `startability`, `executionPlan`, `executions` and `executionsTotal`:
  - `startability` `{ taskId, status, executor, canStart, code, reason, action: "start"|"retry", blockingTasks: [{ id, title, status, missing }], approvalId, executionId, missionId, command }` says whether the web UI can start the task now and, when not, exactly why. Codes that can start: `READY`, `RETRY` (a FAILED task within its retry budget; starting returns it to READY first), `PROVIDER_UNAVAILABLE` (the last attempt found no provider; starting checks again), `APPROVAL_DECIDED` (the awaited approval was decided). Codes that cannot: `RUNNING` (with `executionId` or `missionId`), `DEPENDENCIES` (with `blockingTasks`), `APPROVAL_PENDING` (with `approvalId` and `command`), `BLOCKED` (another recorded reason), `REVIEW`, `FINISHED`, `DRAFT`, `RETRIES_EXHAUSTED`, `AGENT_FIRST`, `AGENT_SCOPE`, `QUESTION` (an agent asked a question: answer it, the task is not started again; with `missionId` and `command`), `CLI_ONLY` (discovery, validation, consolidation and other executors that run commands on this machine are started from the CLI). Computed from stored state only; no provider is probed.
  - `question` `{ text, filesNeeded, filesAllowed, missionId, askedAt, open, answer, answeredAt, answeredBy }` or null: the last question an agent asked about the task (untrusted agent text, cleaned and redacted when stored, at most 2000 characters) and, once answered, the answer. `open` is true while the task waits for it. `filesNeeded` are the files outside the task the agent asks to change, `filesAllowed` those the person allowed with the answer.
  - `executionPlan` `{ executor: "ai"|"agent"|"blocked", provider, mode, reason, keyedProviders, localProviders }`: who would execute an AI-type task under `providers.ai.useAgentsForAnalysis`, as a hint (configuration only: the agent CLIs are not run by a read). `null` for other executors.
  - `executions`: the 20 latest runs of the AI executor for this task (newest first, TaskExecution), `executionsTotal` the full count.
- TaskExecution `{ id, taskId, taskTitle, taskType, executor: "ai"|"agent", status: "RUNNING"|"SUCCEEDED"|"FAILED"|"CANCELLED"|"BLOCKED"|"INTERRUPTED", actor, startedAt, updatedAt, finishedAt, selection: { executor, provider, mode, reason, keyedProviders, localProviders, agentUnavailable }, maxAttempts, current: { attempt, provider, model, role, startedAt } | null, attempts: [{ attempt, provider, model, role: "primary"|"escalation"|"fallback", status: "running"|"succeeded"|"invalid-output"|"failed"|"cancelled", startedAt, finishedAt, durationMs, errorClass, error, issues }], missionId, cancellable, cancelUnavailableReason, cancelRequested: { by, at } | null, errorClass, error, taskOutcome, approvalId }`. `maxAttempts` is an upper bound (every model of the chain retried as often as allowed). `executor: "agent"` means a read-only agent mission ran it (`missionId` links it). Errors are redacted, single line, at most 300 characters; prompts, outputs and task inputs are never included. A RUNNING record whose owning process is gone reads `INTERRUPTED`. `cancellable` is true only when this server process runs it; otherwise `cancelUnavailableReason` says where to stop it.
- `GET /tasks/{id}/history`: paged (`limit`, `cursor`), items `{ id, at, kind: "transition"|"audit"|"comment", from, to, by, reason, type, category, severity, message }`. A `comment` item is a comment or decision on the task (`type` is `comment` or `decision`, `message` its text, at most 300 characters). Cursors are bound to the task.
- `GET /tasks/graph`: `{ nodes, edges, missing, hiddenEdges, focus, depth, total, truncated, limit: 500 }`. Edges go from a dependency to the task that needs it. Over 500 tasks, unfinished tasks are kept first (newest first) and `truncated` is true. `?focus=ID&depth=N` (N from 1 to 5, default 2; `depth` needs `focus`) returns one task's neighbourhood in both directions. `hiddenEdges` counts links to tasks outside the returned nodes. Each node also carries `dueAt` and `interventionApprovalId`. Cycles are not stored by the runtime (it refuses them on creation); the client still detects and marks them.
- Ids must match `task-[A-Za-z0-9-]{1,80}` (400 `VALIDATION` otherwise, the id is not echoed); an unknown id answers 404.

### Types (summary)

```ts
RuntimeStatus { version; available: boolean; storage: 'sqlite'|'file'|'unknown';
  interactionModel: 'CLI_FIRST'|'AGENT_FIRST'|null; language: 'en'|'fr'|null;
  capabilities: { events: boolean; approvalDecisions: boolean; missions: boolean; webAuth: boolean; agentQuestions: boolean; usage: boolean;
    providerConfig: boolean; taskRuns: boolean; executionCancel: boolean; workflowRuns: boolean; taskReview: boolean; approverDaemonRequired: boolean };
  warnings: string[]; checkedAt }
Session { authenticated: boolean; principal: string|null; expiresAt: string|null;
  kind: 'human'|'token'; method: 'webauthn'|'totp'|'bearer'; canDecide: boolean;
  createdAt?; idleExpiresAt?; csrfToken? }   (human sessions only for the last three)
WebAuthState { mode: 'in-process'|'daemon'; rpId; enrolled; credentials: number; enrollmentOpen; totp; passphraseConfigured; decisions; signedIn;
               storeIntegrity: 'VALID'|'LOCKED'|'TAMPERED'|'UNSEALED'|'EMPTY'|'DAEMON'; storeLocked: boolean;
               approverDaemonRequired: boolean; readOnlyReason: string|null; installSteps: string[] }
DecisionBinding { v: 1; kind: 'kelvyron.web.decision'; rpId; nonce; issuedAt; notAfter; decision: 'APPROVE'|'REJECT'|'REVOKE';
  approval: { id; action; target; environment; scope; class; context: { taskId?, missionId? }|null };
  grant: { expiresInMinutes; maxUses }|null; reason }
MissionActionResult { status: 'APPROVAL_REQUIRED'|'RUNNING'|'COMPLETED'|'REVIEW'|'FAILED'|'BLOCKED'|'COLLECTED'|...; taskId?; missionId; approvalId?; parentMissionId?; reason }
MissionDetail { (Mission list item fields); parentMissionId; active; resumable; finishedAt; interactive }
Project { id; name; root; mode: OperatingMode; type: ProjectType; classificationConfidence: number|null;
  status: 'ACTIVE'|'IDLE'|'ARCHIVED'; objective; activeWorkflowRun; lastActivityAt }
Task { id; title; objective; projectId; type; mode; status: TaskStatus; priority: { score } | number;
  assignedAgent; provider; dependencies; expectedOutputs; acceptanceCriteria; workflowRunId; attempts;
  history: { at; from; to; by; reason? }[]; createdAt; updatedAt; blockedReason;
  dueAt: string|null; commentCount: number; decisionCount: number;
  criteriaSummary: { total; met; notMet }; interventionApprovalId: string|null }
  (dueAt is ISO 8601: YYYY-MM-DD, or a date-time with Z or an offset. Tasks stored before these fields
  existed answer null and zero counts.)
WorkflowRun { id; workflowId; name; projectId; status: 'PENDING'|'RUNNING'|'BLOCKED'|'COMPLETED'|'FAILED'|'CANCELLED';
  progress: 0..1; currentStage; stages: { key; title; kind: 'SEQUENTIAL'|'PARALLEL'; status: TaskStatus;
  taskIds; agents; dependsOn; gate? }[]; validation: { rule; status: Verification; detail? }[]; blockers; startedAt; updatedAt;
  autonomy: { approvalId; status: 'ACTIVE'|'EXPIRED'|'REVOKED'|...; until; by; grantedAt } | null   (the mandate, null when the person decides)
  deliberation: { [gate]: { revisions; critiques; escalated; revisionPending; entries: { at; role: 'critic'|'author'|'person'|'system';
    agent; provider; verdict: 'agree'|'revise'|null; summary; issues[] }[] } } | null }
Agent { id; name; domain; mission; status: 'ACTIVE'|'IDLE'|'INACTIVE'; requiredCapabilities; provider;
  assignedTaskIds; recentResults: { taskId; status; at }[] }
Provider { id; name; kind: 'ai'|'agent'; availability: 'AVAILABLE'|'UNAVAILABLE'|'NOT_CONFIGURED'|'UNKNOWN';
  version; auth: 'AUTHENTICATED'|'NOT_AUTHENTICATED'|'NOT_REQUIRED'|'UNKNOWN'; capabilities: string[];
  selectionPolicy; activeMissions: number|null; limitations: string[] }
Approval { id; status; action; class: 'READ_ONLY'|'LOCAL_WRITE'|'SENSITIVE'|'DESTRUCTIVE'|'EXTERNAL';
  target; environment; scope; requestedBy; requestedAt; expiresAt; taskId; context; auditRef; decidedBy;
  integrity: 'VALID'|'TAMPERED'|'UNKNOWN';  (signature check of the stored record; the UI warns on TAMPERED)
  derivedFrom: approvalId|null; decidedByAgents: boolean;  (granted from a person's approval or mandate; decided by the agents under it)
  subject: ApprovalSubject|null }  (what the approval lets happen, read from the targeted task or run, never from the request)
  taskId: the context's task, else the task of a `task:<id>` target (agent.execute names its task only there), else the decision step of a `gate:<runId>:<gate>` target (the step that made this request, when work was sent back); the task detail lists these approvals too.
ApprovalSubject { kind: 'task'|'run'|'gate'; id; missing: boolean;
  task: title; objective; type; status; agent; plannedProvider (the configured agent provider; a run may still fall back); readOnly; deliverable; files[]; acceptanceCriteria[]; runId;
  run: workflowId; objective; status; budgetUsd; tasks (count); mandateScope (run.autonomy only: what the agents may and may not do);
  gate (a `gate:<run>:<key>` target, id = the gate task): gate (key); title; objective; status; acceptanceCriteria[]; runId; workflowId; runObjective;
    reviewed: { id; title; type; status; summary; deliverables: { id; name; version (the latest this task wrote); status }[] }[] (the tasks of the run since the
    previous gate, at most 12, oldest first; at most 5 deliverables each); unlocks: { id; title; type }[] (the tasks that wait for the gate, at most 12) }
SecurityReport { capabilities: { id; name; area; status: 'PASS'|'FAIL'|'SKIP'|'UNKNOWN'; detail; verifiedAt }[];
  knownVulnerabilities: string[]; residualRisks: string[]; selfTestAt }
ActivityEvent { id; type; category; severity: 'info'|'warning'|'error'|'critical'; securityCritical; message; subject; at }
```

`auth` must be `AUTHENTICATED` only when the server actually verified it (for example a successful provider check), otherwise `UNKNOWN`. Security capability ids expected by the UI: `sandbox`, `egress-proxy`, `filesystem-isolation`, `env-allowlist`, `workspace-manifest`, `approval-broker`, `approval-identity`, `approval-signatures`, `keyed-audit`, `state-integrity`, `web-approval-channel` (SKIP when web decisions are off, need the approver daemon or have no passkey), plus any provider specific checks.

## Sign-in endpoints

All POST bodies are JSON objects (at most 16 KiB); WebAuthn fields are base64url strings. Pre-session ceremonies need the browser checks (Origin, Sec-Fetch-Site, `X-Kelvyron-Intent: auth`) but no session.

| Endpoint | Body | Result |
| --- | --- | --- |
| GET /auth/status (public) | | WebAuthState (no secret) |
| POST /auth/enroll/options | `{ code }` (from `kelvyron web enroll`) | `{ enrollId, publicKey }` (PublicKeyCredentialCreationOptions JSON: ES256, EdDSA, RS256; `attestation: "none"`; `userVerification: "required"`) |
| POST /auth/enroll | `{ enrollId, code, passphrase, label, credential: { id, response: { clientDataJSON, attestationObject } } }` | `{ credential, session }`; the code is consumed only on success; 5 wrong codes burn it |
| POST /auth/login/options | `{}` | `{ loginId, publicKey }` (request options: `allowCredentials`, `userVerification: "required"`) |
| POST /auth/login | `{ loginId, credential: { id, response: { clientDataJSON, authenticatorData, signature } }, passphrase? }` | `{ session }` and new cookies. In-process mode with a LOCKED store (first sign-in since the server started): `passphrase` (the approver passphrase) is required, else 423 `PASSKEY_STORE_LOCKED`; a store that fails its seal gives 409 `INTEGRITY` |
| POST /auth/totp/login | `{ code, passphrase }` | `{ session }` (only when TOTP was enabled with `kelvyron web totp enable`) |
| POST /auth/unlock (session, in-process mode) | `{ passphrase }` | `{ storeIntegrity: 'VALID' }`: unlocks the sealed passkey store for a session restored after a restart; 401 on a wrong passphrase (counts as a sign-in failure) |
| POST /auth/logout (session) | `{}` | `{ authenticated: false }`, cookies cleared |

The server verifies: challenge (single use, 5 minutes), `type`, exact origin, no cross-origin or `topOrigin`, RP id hash, flags UP and UV, the signature (ES256 DER, Ed25519, RS256 2048 to 4096 bits) over `authenticatorData || SHA-256(clientDataJSON)`, a strictly increasing signature counter when either side is non-zero, and attestation format `none` with an empty statement at registration.

## Command endpoints

Session POSTs: human session cookie first (else 401 `SESSION_REQUIRED`, even with a valid bearer token), then CSRF, Origin, Sec-Fetch-Site, intent and content type.

### Approval decisions

```
POST /approvals/{id}/decision/options          X-Kelvyron-Intent: approval-decision
Body: { "decision": "APPROVE"|"REJECT"|"REVOKE", "reason": string (3..500, no control or invisible characters),
        "expiresInMinutes": 1..1440 (APPROVE, default 60), "maxUses": 1..10 (APPROVE, default 1) }
200: { stepUpId, binding: DecisionBinding, publicKey: { challenge, rpId, allowCredentials, userVerification: "required", timeout } }

POST /approvals/{id}/decision                  X-Kelvyron-Intent: approval-decision
Body: the same fields plus { "stepUpId", "assertion": { id, response: { clientDataJSON, authenticatorData, signature } } }
200: Approval (the state after the decision, as stored)
401 STEP_UP_REQUIRED (missing, expired, reused, foreign session or approval), 401 STEP_UP_REFUSED (assertion refused),
403 POLICY_REFUSED (AGENT_FIRST or untrusted config for SENSITIVE, DESTRUCTIVE, EXTERNAL grants), 403 DECISIONS_DISABLED,
404, 409 CONFLICT (already decided), 409 INTEGRITY (TAMPERED record), 409 BINDING_CHANGED, 422 VALIDATION
```

Decision window (in-process approver mode only): when a passkey assertion was made in this session less than `security.web.decisionWindowMinutes` ago (global config, default 15, 0 to 60, 0 turns it off; a sign-in with a passkey or a decision confirmed with one opens it) and the request is SENSITIVE, `/decision/options` answers `{ stepUpId, binding, windowed: true, windowExpiresAt }` without `publicKey`, and `/decision` is sent without `assertion`. DESTRUCTIVE and EXTERNAL requests always get `windowed: false` and a `publicKey`. A decision the window allowed does not extend it; logout or a restart closes it. 401 `WINDOW_CLOSED` when it closed between the two calls (nothing decided). The audit entry `web.decision` has `confirmedBy: "window"` or `"passkey"`. `GET /auth/status` gives `decisionWindowMinutes` (0 when off or in daemon mode) and `decisionWindowUntil` (this session, or null).

```
POST /approvals/batch/options                  X-Kelvyron-Intent: approval-decision      (in-process mode only)
Body: { "ids": [1..20 distinct approval ids], "reason", "expiresInMinutes", "maxUses" }   (APPROVE only)
200: { stepUpId, binding: BatchDecisionBinding, windowed, publicKey? }
     BatchDecisionBinding = { v: 1, kind: "kelvyron.web.batch-decision", rpId, nonce, issuedAt, notAfter, decision: "APPROVE",
                              approvals: [the identity fields of each, in order], grant: { expiresInMinutes, maxUses }, reason }

POST /approvals/batch/decide                   X-Kelvyron-Intent: approval-decision
Body: the same fields plus { "stepUpId", "assertion"? }
200: { decided: Approval[], workflowsResumed: runId[], stopped?: { id, message } }
403 BATCH_REFUSED (a DESTRUCTIVE request: decided one by one), 409 BATCH_UNAVAILABLE (daemon mode), 401 STEP_UP_REQUIRED
(another selection, session, expired or reused), 401 STEP_UP_REFUSED, 401 WINDOW_CLOSED, 409 CONFLICT, 409 BINDING_CHANGED, 422 VALIDATION
```

Every request of a batch is checked (decidable, policy, not DESTRUCTIVE) before anything is granted. One passkey assertion signs the digest of the whole binding, or none when every request is SENSITIVE and the decision window is open. Audited as `web.decision.batch` with the granted ids and `confirmedBy`.

`publicKey.challenge` is `base64url(SHA-256(canonical(binding)))` (JSON with sorted keys, as `runtime/core/util/ids.mjs`). The browser recomputes it before calling `navigator.credentials.get` and shows every binding field; it refuses to continue on a mismatch. The step-up is valid 2 minutes, single use, bound to the session and the approval. At decision time the server rebuilds the binding from the current record and the submitted fields and requires it to be identical, so a confirmation obtained for one approval, decision, expiry, number of uses or reason is useless for any other. REJECT and REVOKE remain possible in AGENT_FIRST (they remove authority). A decision is recorded with `approver.channel = "web-webauthn"`, audited as `web.decision`; refusals as `web.step_up.failed`.

### Missions

```
POST /tasks/{id}/run                X-Kelvyron-Intent: mission   Body: {}
POST /tasks/{id}/answer             X-Kelvyron-Intent: mission   Body: { "text": string (1..4000, no control or invisible characters), "allowFiles"?: boolean }
POST /missions/{id}/messages        X-Kelvyron-Intent: mission   Body: { "text": string (1..4000, no control or invisible characters) }
POST /missions/{id}/cancel          X-Kelvyron-Intent: mission   Body: {}
GET  /missions/{id}                 (read: bearer or session)
```

- `run` goes through `orchestrator.runTask` exactly like `kelvyron run`: an unapproved task answers `{ status: "APPROVAL_REQUIRED", approvalId }` (the approval request is created and the task blocked), an approved one starts in the background and answers 202 `{ status: "RUNNING", missionId }` once running (or the final outcome if it ends within 3 s). It starts tasks of the `agent`, `ai` and `gate` executors (an AI run answers with `executionId` and `executor`); other executors answer 409 `NOT_STARTABLE` with code `CLI_ONLY`. Before starting, the server computes `startability`: a task that cannot start answers 409 `{ error: { code: "NOT_STARTABLE", message }, startability }` (the message is the precise reason: dependencies with their titles and statuses, the pending approval, already running, retry budget used up...). A FAILED task within its retry budget is first returned to READY (audited `web.task.retry`). AGENT_FIRST answers 409 `AGENT_FIRST` for agent tasks. At most 2 web-started runs (missions and AI runs together) at once (429 `TOO_MANY_RUNS`).
- `messages` continues a finished mission's agent session (`missions.continue`, same as `kelvyron mission continue`). The agent.execute check comes first: without a usable approval the request is created and the answer is `APPROVAL_REQUIRED` (no mission is created). The text is not copied into the audit (only its length).
- `answer` answers the question an agent asked about a task (`orchestrator.answerQuestion`, same as `kelvyron task answer`). Only a task BLOCKED on an open question accepts it (else 409 `NOT_WAITING`). `allowFiles: true` adds the question's `filesNeeded` to the task before the session resumes (422 `VALIDATION` when it names none, or when the value is not a boolean). The agent.execute check comes first: without a usable approval the request is created and the answer is `APPROVAL_REQUIRED` (nothing else changes; the question stays open). With it, the answer is recorded on the task, the task is claimed again and the agent's session goes on in a new mission whose prompt carries the question and the answer; its result is validated like any run (it may ask again). Answers 202 `{ status: "RUNNING", missionId, parentMissionId }` once running. The audit records `web.task.answer`, `task.question` and `task.question.answered` with sizes, not the text.
- `cancel` stops the agent process (SIGTERM to its process tree), as `kelvyron mission cancel`.
- Audited as `web.mission.start`, `web.task.answer`, `web.task.start` (AI and gate tasks), `web.task.retry`, `web.mission.message`, `web.mission.cancel`.

### Review of a task

```
POST /tasks/{id}/change             X-Kelvyron-Intent: task-review   Body: { "resultSha256": string; "list": "sensitive" | "changed"; "index": number }
200: FileChange { list; index; file; base: "GIT" | "NEW" | "NO_GIT" | "UNKNOWN";
  before, after: { kind: "FILE" | "LINK" | "FOLDER" | "SPECIAL"; executable; size; target } or null;
  content: "TEXT" | "SECRET" | "TOO_LARGE" | "BINARY" | "UNREADABLE" | "NONE" | "NOTE";
  hunks: [{ lines: [{ op: " " | "+" | "-"; before, after: line number or null; text; cut }] }];
  added; removed; notShown; masked; lastBreak; sha256 }
POST /tasks/{id}/accept/options     X-Kelvyron-Intent: task-review   Body: { "note"?: string (1 to 500 characters); "read"?: [{ list; index; sha256 }] (at most 100) }
200: { stepUpId; binding: TaskReviewBinding; publicKey (WebAuthn request options) }
TaskReviewBinding { v: 1; kind: "kelvyron.web.task-review"; rpId; nonce; issuedAt; notAfter; action: "task.accept";
  task { id; title; resultSha256; sensitiveFiles }; read: { files; sha256 } or null; note }
POST /tasks/{id}/accept             X-Kelvyron-Intent: task-review   Body: { "note"?: string; "stepUpId"; "assertion" }
200: { taskId; status: "COMPLETED"; workflowResumed: run id or null }
POST /tasks/{id}/send-back          X-Kelvyron-Intent: mission       Body: { "text": string (3..4000); "resultSha256": string }
200: { taskId; status: "SENT_BACK"; workflowResumed: run id or null; started: the answer of POST /tasks/{id}/run or null }
```

- A file is named by its place in the lists of `personReview`, never by a path. `sha256` of a `FileChange` is an opaque mark of the file as it was read: it is valid for the running server only and is not the SHA-256 of its content. `text` is redacted but not cleaned: the UI makes invisible characters visible. `NOTE` is an entry of the list that is a remark of the runtime, not a file.
- `read` lists the files that were opened, with their marks. `binding.read` holds their number and the SHA-256 of the canonical JSON of that list, `null` when none was opened. Both steps of the acceptance answer 409 `FILE_CHANGED` when one of them changed since; the UI reads them again.
- Before any passkey prompt the UI checks that the binding names the task, the `personReview.resultSha256` it read, the files it read and the note, and that the challenge is the digest of that binding. The step-up is single use and tied to the session.
- 409 `NOT_IN_REVIEW`, 409 `BINDING_CHANGED` (the result is no longer the one that was read), 409 `CHECKS_FAILED` (a mandatory check failed: `kelvyron task review ID --exception`), 409 `REVIEW_ON_CLI` with the separate approver identity, 409 `NOT_ENROLLED`, 401 `STEP_UP_REQUIRED` or `STEP_UP_REFUSED`; for `send-back`, 409 `CONFLICT` with the reason of `cannotSendBack`.
- `workflowResumed` is set when the run went on (never when its autopilot was paused). `started` is for a task that belongs to no run.
- `capabilities.taskReview` says whether accepting is offered; sending back only needs a signed-in person.

### Task runs

```
POST /executions/{id}/cancel        X-Kelvyron-Intent: mission   Body: {}
200: TaskExecution (cancelRequested set)
401 SESSION_REQUIRED (bearer token or no session), 403 CSRF_REFUSED / ORIGIN_REFUSED / INTENT_REQUIRED,
400 VALIDATION (bad id), 404, 409 CONFLICT (not running), 409 NOT_CANCELLABLE (run by another process: the CLI or another server)
```

Cancel aborts the provider call through its `AbortController` (the HTTP request to the model, a backoff wait, or the read-only agent mission). The task returns to READY within its retry budget (FAILED otherwise), the execution ends `CANCELLED`, and the cancellation is audited twice: `web.execution.cancel` (who, from the web) and `task.execution.cancelled`. A run started by `kelvyron run` in a terminal is listed and followed but can only be stopped there.

### Autopilot of a run

```
POST /workflow-runs/{id}/run        X-Kelvyron-Intent: mission   Body: {}
202: { status: "RUNNING", runId, startedAt, reason: null, autopilot }     a chain started
200: { status: "WAITING", runId, startedAt: null, reason, autopilot }     on, nothing ready yet (reason says why)
POST /workflow-runs/{id}/stop       X-Kelvyron-Intent: mission   Body: {}
200: { status: "PAUSED", runId, startedAt: null, reason: null, autopilot }
401 SESSION_REQUIRED, 403 CSRF_REFUSED / ORIGIN_REFUSED / INTENT_REQUIRED, 400 VALIDATION (bad id), 404,
409 NOT_STARTABLE (the run is finished), 409 AGENT_FIRST
```

### Objectives from the web UI

```
POST /objectives/folder             X-Kelvyron-Intent: mission   Body: {}
200: { state, remote, host, branches: [{ name, commits: number | null }], command: string | null, cause }
     state: "OFF" (git.checkRemote is false) | "NONE" (no git remote) | "CURRENT" | "BEHIND" | "UNKNOWN"
     cause (UNKNOWN only): "TIMEOUT" | "ACCESS" | "NETWORK" | "OTHER"; host is null for a local address (show remote)
     Contacts the git remote of the project (at most 8 s) and changes nothing in the folder. Informs, never prevents POST /objectives.
POST /objectives/logins             X-Kelvyron-Intent: mission   Body: {}
200: { logins: [{ provider: string; expiresAt: string; expired: boolean; command: string }] }
     The agent logins of this computer that end within two hours or have ended, and the command that signs in again.
     Informs, never prevents POST /objectives.
POST /objectives/options            X-Kelvyron-Intent: mission   (only when agentsDecide is true)
Body: { "objective": string (3..2000), "agentsDecide": true, "budgetUsd": number (0 < x <= 10000) | null, "language"?: "en" | "fr" | null }
200: { stepUpId, binding: ObjectiveBinding, windowed, windowExpiresAt?, publicKey? }   (in-process approver mode)
200: { confirmAfter: true, mode: "daemon" }   (daemon mode: nothing to sign before the objective exists)
     ObjectiveBinding = { v: 1, kind: "kelvyron.web.objective-mandate", rpId, nonce, issuedAt, notAfter, action: "run.autonomy",
                          objective: { sha256 (hex, of the trimmed text with \n line endings), length }, budgetUsd }
POST /objectives                    X-Kelvyron-Intent: mission
Body: { objective, agentsDecide, budgetUsd?, language? } plus { stepUpId, assertion? } when agentsDecide is true (in-process mode only)
     language: the interface language of the person ("en" or "fr"), recorded on the run; the agents and AI calls of the run
     write in it when the project has no "language" of its own. Not part of the binding (it grants nothing). Another value: 422.
201: { runId, workflowId, autonomy: { approvalId, status: "ACTIVE" | "PENDING", until } | null, started: chain result | null, warning? }
POST /workflow-runs/{id}/revise     X-Kelvyron-Intent: mission   Body: { "feedback": string (3..4000), "tasks"?: string[] (1..12 task keys) }
202: { runId, status: "REVISING" (the plan goes back to the author) | "REWORKING" (the delivered work goes back to the agents), started }
401 SESSION_REQUIRED / STEP_UP_REQUIRED / STEP_UP_REFUSED / WINDOW_CLOSED, 403 POLICY_REFUSED / DECISIONS_DISABLED,
409 BINDING_CHANGED (another objective or budget than the one signed), 409 NOT_INITIALIZED,
409 CONFLICT (revise: neither the plan and its tasks nor the delivered work are waiting for a decision, or the work was already sent back 5 times), 404 (unknown run), 422 VALIDATION
```

- Without `agentsDecide` the run is created as with `kelvyron plan` (autopilot on) and started; the person decides at each gate. No confirmation is needed: creating a plan grants nothing.
- With `agentsDecide` the passkey signs the binding (or, the request being SENSITIVE, the decision window confirms it); the server recomputes the binding from the submitted objective and budget and requires it to be identical, then creates the run and grants the mandate with `approver.channel = "web-webauthn"`. Audited `web.objective.created` (`agentsDecide`, `mandate`, `confirmedBy`).
- Daemon mode (`security.approver.mode = "daemon"`): with `agentsDecide` the run is created with its autopilot off and the mandate request PENDING (`autonomy.status = "PENDING"`, `started: null`); audited `confirmedBy: "pending-daemon"`. The person then decides that request like any other (`/approvals/{id}/decision/options` and `/decision`): the approval daemon checks the passkey proof and signs the mandate. For a `run.autonomy` request the server always uses 7 days (10080 minutes) and one use, whatever the form sends, and the binding shows exactly those terms. Approved or rejected, the run starts (`workflowResumed` carries its id when a chain started): approved, the agents decide; rejected, the person decides each step. In both modes, a run view's `autonomy.status` is `ACTIVE` only for a mandate that is valid (in daemon mode: carrying a daemon grant that verifies).
- `revise` withdraws the pending request of the plan and tasks gate and lets the author revise them (docs/objective-delivery.md); audited `web.objective.changes_requested`.

See docs/autopilot.md for the behavior. In short:

- `run` turns the run's autopilot on (persisted on the run, audited `autopilot.on` with the person) and looks at the run at once: the ready tasks start through `orchestrator.runWorkflow`, the loop of `kelvyron run --workflow`. Each finished task starts the ones that depend on it with their assigned agent. The chain stops by itself at an approval or decision gate, a human review, a failure, or when nothing is ready, and the autopilot picks the run up again as soon as a task is ready. Pressing it again is harmless (one chain per run).
- `reason` (WAITING) is one fixed sentence: waiting for an approval (with its id), a review, a failed task to retry, or no task ready.
- `stop` pauses the autopilot (persisted, `autopilot.off` with the reason "paused from the web UI") and aborts the run's chain in this server: the running step is cancelled and nothing else starts. Only a person turns it on again.
- The supervisor runs in `kelvyron serve` (pass every `autopilot.intervalMs`, 5 s): it also resumes runs after approvals granted with the CLI and after a restart. Without it (`--no-autopilot`, or a server created without the option), web actions still start the run they concern.
- After a web approval that unblocks a task of a run: the run continues by itself if its autopilot is on, or was never set (it is then turned on). A run a person paused stays paused. The decision answer carries `workflowResumed`: the run id when a chain started, else null.
- `GET /workflow-runs` items carry `chain` (`{ active: true, startedAt, trigger: "request"|"approval"|"tick"|"chain-end" }` while the autopilot runs a chain in this server, else null) and `autopilot` (`{ enabled, by, since, budgetUsd, pausedReason, pausedAt, spentUsd, uncostedCalls }`, null when never set). `capabilities.workflowRuns` says whether the endpoints exist. `commandsRunByKelvyron` is `false` when the run changed code and KELVYRON ran no test or command on it itself (no criterion it checks by a command, no tests before a review), `true` when it ran one, `null` when no task changed code.
- `GET /workflow-runs` items carry `autoRetries` (`[{ taskId, retry, of, at, errorClass }]`): the failed tasks of the run KELVYRON will try again by itself, empty when the autopilot is off or nothing is retried automatically. The Objective page announces the next attempt instead of asking the person to retry.
- `GET /workflow-runs` items carry `failures` (`[{ taskId, reason }]`): why each failed task of the run failed, secrets and the home folder hidden, at most 400 characters. The Objective page says the reason of the first one.

### Steps created during a run

A run of the `objective-delivery` workflow creates tasks once a person approved its task list (docs/objective-delivery.md). `GET /workflow-runs` items list them in `stages` after the steps of the definition, with keys `work:<key>`, their `dependsOn` (keys of other created stages) and their agents, then the `delivery-acceptance` gate. Every decision gate stage carries `gate` (its name); its approval has the target `gate:<runId>:<gate>`.

The Objectives page (`/objectives/:runId`) reads these stages as four phases of an objective-delivery run (workflow definition version 2.0.0): Understand (`clarify`), Plan and tasks (`plan`, `breakdown`, `plan-and-tasks-approval`, `create-tasks`), Work (`work:*`) and Acceptance (`delivery-acceptance`). A run keeps the stages of the definition version it started with. What the AI wrote at each step is the latest deliverable of its task (`GET /tasks/{id}`, then `GET /deliverables/{id}/versions/{n}/content`).

### Provider configuration

```
GET  /providers/settings                     (read: bearer or session)
200: ProviderSettings {
  providers: [{ id; kind: 'ai'|'agent'|'research'; detected: boolean|null; authenticated: boolean|null; method; lastCheckAt;
                key: { provider; variable; stored; last4: string|null; updatedAt; environmentSet; source: 'environment'|'store'|'none';
                       protection: 'daemon'|'keyring'|'file'|null } | null }];
  settings: [{ path; label; kind: 'order'|'choice'|'int'|'usd'|'model'|'loopbackUrl'; options; min; max; nullable; value }];
  writable: boolean; notWritableReason; storeError; note;
  storeWarning: string|null (keys kept unencrypted: no usable keyring); keyStorage: string (where keys are kept);
  warning?: string|null (POST result only: the change was stored unencrypted) }

POST /providers/config/options               X-Kelvyron-Intent: provider-config
Body: { "change": Change }
200: { stepUpId, binding: ProviderConfigBinding, publicKey: { challenge, rpId, allowCredentials, userVerification: "required", timeout } }

POST /providers/config                       X-Kelvyron-Intent: provider-config
Body: { "change": Change, "stepUpId", "assertion", "value"? (SET_KEY only: the key itself) }
200: ProviderSettings (after the change)

```

### Project settings

```
GET  /settings                               (read: bearer or session)
200: ProjectSettings {
  settings: [{ path; section: 'project'|'execution'|'deliverables'; label; kind: 'choice'|'int'|'minutes'|'color'|'text';
               options?; min?; max?; maxLength?; nullable?; value }];   (the task timeout is shown and sent in minutes)
  agents: [{ id; name; domain; custom; status; on: boolean; busy: boolean }];
  writable: boolean; notWritableReason: string|null; note }

POST /settings/options                       X-Kelvyron-Intent: settings
Body: { "change": { "type": "PROJECT_SETTINGS", "values"?: { path: value }, "agents"?: { agentId: boolean } } }
200: { stepUpId, binding: ProviderConfigBinding (change.type "PROJECT_SETTINGS", values and agents sorted), publicKey }

POST /settings                               X-Kelvyron-Intent: settings
Body: { "change", "stepUpId", "assertion" }
200: ProjectSettings (after the change)
```

The editable paths are `mode`, `language`, `resources.maxRetries` (0 to 10), `resources.taskTimeoutMs` (1 to 1440 minutes),
`deliverables.export.organization` (one line, at most 120 visible characters), `deliverables.export.accentColor` (`#RRGGBB`),
`deliverables.export.language` and `deliverables.export.evidence`; any other path is 422. Settings are written to the project
configuration as `kelvyron config set` and `kelvyron mode set` do (the trust digest of a trusted file is renewed); agents are turned on
or off as `kelvyron agent activate|deactivate` do, and an agent at work (RUNNING, WAITING, REVIEW) cannot be turned off (409
`AGENT_BUSY`). Same rules as provider changes: human session and CSRF (the bearer token gets 401), a passkey per change over the
exact change, single use, bound to the session (a provider step-up is refused here, and a project change on `/providers/config`),
refused in an agent session, in AGENT_FIRST mode and without an enrolled passkey (`writable` false with the reason). Audited as
`web.settings.changed` (paths, values before and after, agents); refusals as `web.step_up.failed` with `purpose: "settings"`.

```
POST /deliverables/{id}/versions/{n}/export   X-Kelvyron-Intent: deliverable-export
Body: { "format": "pdf"|"html" (default "pdf"), "draft"?: boolean }
201: GeneratedExport { name; format: 'pdf'|'html'; draft; approved; sizeBytes; fallback: string|null }
Same as `kelvyron deliverable export`: writes `<workspace>/exports/SLUG-vN[-draft].pdf|html`, records its sha256 on the version (so
GET .../exports/{name} serves it) and audits `deliverable.exported` (actor `web:<user>`, `channel: "web"`). Human session and CSRF
only; the bearer token gets 401. A version that is not APPROVED is refused with 409 `CONFLICT` unless `draft` is true (working draft,
marked as such) while `deliverables.export.requireApproval` is true. Without Chrome or Chromium on the
runtime host a PDF request writes the HTML (`format: "html"`, `fallback` says so). One export at a time per server (409 `BUSY`).
404 for an unknown deliverable or version, 422 for a bad body. `capabilities.deliverableExport`.

POST /deliverables/{id}/versions/{n}/approve/options   X-Kelvyron-Intent: deliverable-approval
Body: { "note"?: string (1 to 500 characters) }
200: { stepUpId; binding: DeliverableApprovalBinding; publicKey (WebAuthn request options) }
DeliverableApprovalBinding { v: 1; kind: "kelvyron.web.deliverable-approval"; rpId; nonce; issuedAt; notAfter;
  action: "deliverable.approve"; deliverable { id; slug; version; name; contentSha256 }; note }
`publicKey.challenge` is base64url(SHA-256(canonical JSON of the binding)). Before any passkey prompt the UI checks that the binding
names the version it shows, the content SHA-256 it read (`sha256` of the version) and the note typed, and that the challenge is the
digest of that binding; otherwise nothing is signed or sent.

POST /deliverables/{id}/versions/{n}/approve   X-Kelvyron-Intent: deliverable-approval
Body: { "note"?: string; "stepUpId"; "assertion" }
200: ApprovedDeliverable { id; slug; version; status: "APPROVED"; approvedBy; approvedAt }
Same as `kelvyron deliverable approve`, with the person signed in as approver (channel `web-webauthn`); the stored content must
still match its recorded hash (409 `INTEGRITY` otherwise). The step-up is single use and tied to the session; 401 `STEP_UP_REQUIRED`
when it is missing, expired or reused, 409 `BINDING_CHANGED` when the version or the note differs from the prepared one, 401
`STEP_UP_REFUSED` for a refused assertion, 409 `ALREADY_APPROVED`, 409 `NOT_ENROLLED` without a passkey. Only in the in-process
approver mode with web decisions on: 403 `APPROVER_DAEMON_REQUIRED` or `DECISIONS_DISABLED` like a decision, 409 `APPROVE_ON_CLI`
with the separate approver identity. Audited as `web.deliverable.approved`; refusals as `web.step_up.failed`.
`capabilities.deliverableApproval`.

POST /providers/check      X-Kelvyron-Intent: provider-check   Body: {}
200: { at; providers: [{ id; kind: "ai" | "agent"; status }] }
     The same check as `kelvyron provider check`: each configured AI service lists its models, each agent CLI gives its
     version and login status. No prompt is sent and no setting changes. The result is kept in the project state and read
     with GET /providers. Requests made at the same time share one check. Audited as `web.providers.checked`.

POST /security/self-test   X-Kelvyron-Intent: security-self-test
Body: {}
200: SelfTestRun { at; recorded: boolean; detail: string|null; results: { [capability]: "PASS"|"FAIL"|"SKIP" } }
The isolation self-test of `kelvyron doctor` (real sandbox with every boundary probe, workspace manifest, approval broker), run by
the server, recorded in `<KELVYRON_HOME>/security/self-test.json` and audited as `security.selftest` (`channel: "web"`). A
measurement, not a decision: human session and CSRF, no passkey; the bearer token gets 401. 403 `AGENT_SESSION` when the server runs
inside an agent session, 409 `BUSY` while one runs. `capabilities.securitySelfTest`.

Change = { type: 'SET_KEY', provider: 'anthropic'|'openai'|'gemini'|'xai'|'brave', valueSha256: hex SHA-256 of the key, length: 8..512, last4: last 4 characters when length >= 20, else null }
       | { type: 'REMOVE_KEY', provider }
       | { type: 'SETTINGS', values: { [path]: value } }   (1 to 12 paths from settings[].path; null = none or default)
ProviderConfigBinding { v: 1; kind: 'kelvyron.web.provider-config'; rpId; nonce; issuedAt; notAfter; change: Change (+ variable for keys, values normalized) }
```

- A key is never returned by any endpoint: only `stored`, at most `last4` (keys of 20 characters or more) and `updatedAt`. The binding signed by the passkey holds the key's SHA-256, length and last 4, never the key. The key is sent once, in the confirmation, and must match the confirmed digest, length and ending (else 409 `BINDING_CHANGED`, nothing stored). Key charset: letters, digits and `. _ ~ + / = : -`.
- Editable settings (closed list, written to `$KELVYRON_HOME/config.json`, never to the project config): `providers.ai.order`, `providers.agents.order`, `providers.agents.default`, `resources.maxConcurrency` (1 to 16), `resources.maxAgentSessions` (1 to 5), `resources.budgetUsd` (0 to 100000 or null), `providers.ai.useAgentsForAnalysis` (`auto`, `always` or `never`, docs/provider-reference.md), `providers.ai.ollama.baseUrl` (https, or http to loopback; no credentials, query or fragment), `providers.ai.costPolicy` (`cheapest`, `balanced` or `best`), `providers.ai.anthropic.efforts.<complexity>` and `providers.ai.openai.efforts.<complexity>` (complexity `low`, `medium` or `high`; the levels that provider accepts, or null), and per agent provider `providers.agents.<id>.model`, for providers that report a cost `providers.agents.<id>.maxBudgetUsd` (0.01 to 1000), and for Claude Code and Codex `providers.agents.<id>.models.<complexity>` (a model name, or null) and `providers.agents.<id>.efforts.<complexity>` (the levels that CLI accepts, or null); docs/provider-reference.md, "Cost: models, effort and cost policy". Anything else (security settings, sandbox, approver mode, `bwrapPath`, commands, `apiKeyEnv`, remote base URLs) is 422.
- Refusals: 401 `SESSION_REQUIRED`, 403 `CSRF_REFUSED`/`ORIGIN_REFUSED`/`INTENT_REQUIRED`, 409 `AGENT_FIRST` (AGENT_FIRST mode), 403 `AGENT_SESSION` (the server runs inside an agent session), 409 `NOT_ENROLLED`, 401 `STEP_UP_REQUIRED` (missing, expired, reused or foreign step-up), 401 `STEP_UP_REFUSED`, 409 `BINDING_CHANGED`, 422 `VALIDATION` (messages never echo a key), 413 over 16 KiB.
- Audited without values: `web.provider.key.set`, `web.provider.key.removed` (provider, variable, passkey reference), `web.provider.settings` (paths, before and after values, which are not secrets), `web.step_up.failed`.

## Usage

```
GET /usage?from=YYYY-MM-DD&to=YYYY-MM-DD&groupBy=day|provider|project|task|mission|model&scope=project|all   (read: bearer or session)
200: UsageReport { from; to; groupBy; scope: 'project'|'all'; projects: number; currency: 'USD'; totals: UsageTotals; groups: (UsageTotals & { key: string|null; label })[]; truncated;
  budgets: [{ scope: 'project'|'mission'; subject; capUsd; actualUsd; basis: 'estimated'|'reported'; reportedUsd; level: 'none'|'ok'|'warning'|'exceeded'; enforcement }];
  alerts: [{ level: 'warning'|'exceeded'; scope; subject; provider?; project?; capUsd; actualUsd; basis; message }]; notes: string[] }
UsageTotals { calls; failures; usageReportedCalls; usageUnreportedCalls; inputTokens; outputTokens; cacheReadTokens; cacheWriteTokens;
  reportedCostUsd; reportedCostCalls; estimatedCostUsd; estimatedCostCalls }   (each token or money total: number, or null = not reported)
```

- Defaults: the last 30 days, `groupBy=day`. Days are UTC and inclusive. At most 366 days; `from` after `to`, invalid dates, unknown or repeated parameters: 400 `VALIDATION` with a fixed message. At most 200 groups (`truncated`); at most 200000 ledger rows scanned.
- Never invented: a total is null when no call in the group reported it. `reportedCostUsd` is what the provider reported (Claude Code's `total_cost_usd`; on a subscription the CLI calls it an estimate, not a charge); `estimatedCostUsd` is KELVYRON's estimate from reported tokens and configured pricing. A ledger row without a mission id, cache tokens or a reported cost counts those as not reported.
- Budgets: the project budget (`resources.budgetUsd`) against the all-time estimated cost (what the runtime enforces); per agent provider, the per-mission cap (`maxBudgetUsd`) against the highest reported mission cost in the range. An alert is raised at 80 % of a cap and when it is reached.
- `scope=project` (the default): the project the request names (`groupBy=project` has one group). `scope=all`: every project the server knows (the registry, forgotten projects excluded), each row counted in the project that recorded it; `groupBy=project` has one group per project, labelled with its name; each project keeps its own budget (`subject` is the project name; a per-mission cap is listed as `<project>: <provider>` only where a mission used it in the range). A server without a project of its own answers `scope=all` without a project id; any other usage request needs one (400 `PROJECT_REQUIRED`).
- Not passed through the generic `redact` (its field-name rule would mask every `*Tokens` number); task titles and ids are redacted value by value.

## Real-time events

```
GET /events[?mission=ID[&after=SEQ] | ?projects=all][&project=ID]   (text/event-stream; bearer token or session cookie)
id: <id>
data: { "id": string, "type": RuntimeEventType, "at": ISO date, "subject": string|null, "data": object }
```

Event types: `execution.started`, `execution.progress`, `execution.finished` (a task run of the AI executor started, chose an executor or provider, started or ended an attempt, was asked to cancel, finished; `subject` is the task id and `data` carries `executionId`, `taskId`, `provider`, `model`, `attempt`, `maxAttempts`, `role`, `executor`, `mode`, `reason`, `durationMs`, `status`, `errorClass`, `approvalId`, `by`), `runtime.status.changed`, `agent.started`, `agent.completed`, `agent.failed`, `task.created`, `task.status.changed`, `workflow.started`, `workflow.progress.changed`, `workflow.completed`, `approval.requested`, `approval.resolved`, `security.alert.created`, `provider.status.changed`, `mission.output` (only on a stream opened with `?mission=ID`; `data` is a mission log line `{ missionId, seq, at, stream, level, text }`, resumable with `after` = the last `seq` read), and `projects.changed` (only on a stream opened with `?projects=all`, not combined with `mission`: another project of the registry recorded an event; `subject` and `data.project` are its id, and nothing else of that project is sent; at most one per project per second; the web UI refetches `GET /projects`).

Source: the keyed audit log, tailed once a second by one shared poller (at most 256 KiB per tick) and mapped to the types above; `data` carries a fixed whitelist of fields, terminal-filtered and redacted. Limits: 8 concurrent streams (429), 30 minutes per stream (the client reconnects; `retry: 5000`), heartbeat comment every 15 s, events over 8 KiB dropped, a slow client (over 256 KiB buffered) is disconnected. No `Last-Event-ID` replay of audit events.

The frontend opens the stream only when `capabilities.events` is true, ignores unknown types, reconnects with exponential backoff (capped at 30 s), and refetches read models on each event (not on `mission.output`). Event payloads are treated as untrusted text.

## Design notes

- The SSE stream is fed by tailing the keyed audit log in the API layer; the runtime core has no event emitter of its own.
- Read model additions (`projectId` on tasks, per-run stage status, agent status and workload, provider availability and auth status, the structured security report) are derived at read time; nothing is persisted for them.
- The isolation capabilities of the security report (`sandbox`, `egress-proxy`, `filesystem-isolation`, `env-allowlist`, `workspace-manifest`, `approval-broker`) come from the last isolation self-test on this machine (`kelvyron doctor`, or `POST /security/self-test` from the Security page), read from its keyed record (`<KELVYRON_HOME>/security/self-test.json`); reading the report never starts a sandbox. `UNKNOWN` without a record, or when it is more than 7 days old or was made under another kernel; `FAIL` for all six when the record does not verify; `sandbox` is `FAIL` whenever `security.agentSandbox` is `disabled-unsafe`. `selfTestAt` is the date of the record (null without a valid one).
- Settings: only provider keys and the closed list of provider and resource settings above can be changed over HTTP (`POST /providers/config`); every other setting, and all security settings, stay CLI and config-file only.
- Agents run non-interactively (stream-json, no stdin channel): a running agent cannot be interrupted or sent a message. When it needs a decision it stops and asks, and the answer (`POST /tasks/{id}/answer`) or a follow-up message (`POST /missions/{id}/messages`) continues its session in a new mission.
