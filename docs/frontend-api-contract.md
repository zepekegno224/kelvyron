# Frontend API contract (proposed)

Status: READ ENDPOINTS IMPLEMENTED (read-only). `bootstrap serve` (`runtime/api/server.mjs`, node:http, no dependencies) serves every read endpoint below. Approval decisions over HTTP, web sessions and real-time events remain NOT implemented; they need a separately audited channel. Tests: `tests/integration/api-server.test.mjs`, `tests/integration/api-pagination.test.mjs`, `tests/integration/api-tasks.test.mjs`.

## Implementation status

| Item | Status |
| --- | --- |
| GET /health (no auth, returns only `{"status":"ok"}`) | Implemented (addition to the contract) |
| All read endpoints listed below | Implemented |
| GET /session | Implemented: reports the bearer token context (`authenticated: true`, `principal: "local-token"`, `expiresAt: null`) |
| POST /approvals/{id}/decision | Refused: 501 `APPROVAL_DECISIONS_DISABLED` with the equivalent CLI command (`bootstrap approval grant ID` or `reject`). `capabilities.approvalDecisions` is false |
| GET /events (SSE) | Not implemented: 501, `capabilities.events` is false |
| Cookie session (`bootstrap ui login`) | Not implemented: replaced by a bearer token, see below |

### Security measures of the implemented server

- Binds to a loopback address only (127.0.0.1 by default). There is no remote mode: non-loopback addresses are always refused. Refused inside an agent session.
- Bearer token: 32 random bytes generated at each start, written to `$BOOTSTRAP_HOME/api/token` (0600, directory 0700, refused if the directory is a link or owned by another user), never printed or logged, removed on shutdown. Compared in constant time (SHA-256 of both sides, then `timingSafeEqual`). Every endpoint except `/health` requires it (401 otherwise).
- In live mode the Vite dev proxy adds the header from `BOOTSTRAP_API_TOKEN` server side, so the browser never sees the token (same goal as the HttpOnly cookie of the original proposal).
- DNS rebinding: the `Host` header must be `localhost`, `127.0.0.1` or `[::1]` (any port), otherwise 421. A browser `Origin`, when present, must be loopback too (403). No CORS headers are ever sent.
- GET and HEAD only (405 with `Allow`); request bodies refused (413); headers capped at 8 KiB; request timeout 10 s, header timeout 3 s, idle sockets closed after 5 s; 4 requests processed at once (503 beyond). Connections: only a client that has presented the token keeps a connection alive (every unauthenticated response carries `Connection: close`); past 64 open connections the oldest one without the token is evicted (hard cap 256).
- Headers: `Content-Type: application/json`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, CORP and COOP same-origin.
- Errors are JSON `{ "error": { "code", "message" } }`, with no stack trace; messages are redacted and the Bootstrap home path is replaced by `$BOOTSTRAP_HOME`.
- Read models copy whitelisted fields only (no task inputs or results, no approval signatures, no audit hashes or MACs, no key material, approver hash or salt, tokens or environment values), and every response goes through the CLI redaction (`redact`). Workspace text is returned as data.
- The server never writes project state, never runs a provider check, network probe or provider binary, and never approves or executes anything. Workflow run status is recomputed without persisting it. Provider availability comes from configuration presence and the result stored by the last `bootstrap provider check`; `auth` is `AUTHENTICATED` only when that check succeeded for a remote provider.
- Hostile state files (FIFO, invalid JSON) produce a JSON error through the bounded readers, never a hang.

Typed source of truth on the frontend side: `frontend/src/types/domain.ts`, `frontend/src/types/events.ts`, `frontend/src/services/api/adapter.ts`, `frontend/src/services/api/mappers.ts`.

## Principles

- The server is a thin read model and command boundary over the existing runtime core (state manager, task engine, workflow engine, approval broker, audit log). No orchestration logic in the HTTP layer and none in the browser.
- The frontend is never a privileged alternative to the CLI. Anything the browser can trigger must go through the same authorization and audit path as the CLI.
- Same origin only. Base path `/api/v1`. JSON only (`Content-Type: application/json`).
- Unknown or unverified values are reported as `UNKNOWN`, never as a positive state.
- Responses never contain credentials, API keys, tokens, key files, or raw environment values.

## Authentication model

Implemented today: a bearer token (see Implementation status). The cookie model below remains the target for a future web session service.

- Session cookie set by the server: `HttpOnly`, `Secure` (outside localhost), `SameSite=Strict`, short lifetime. The browser never sees or stores a token. No `Authorization` header, nothing in `localStorage`.
- Session creation is out of scope for the browser for now. A suggested flow: `bootstrap ui login` on the trusted CLI prints a one time link bound to localhost.
- `401` means missing or expired session, `403` means the session lacks permission. The frontend shows both explicitly.
- Mutating requests require the header `X-Bootstrap-Intent` (CSRF defense in addition to SameSite) and must be rejected without it.
- Agent sessions must never be able to obtain a web session (same rule as approvals today: agent sessions cannot approve).

## Read endpoints

List endpoints (`/projects`, `/tasks`, `/workflow-runs`, `/agents`, `/approvals`, `/activity`, `/tasks/{id}/history`) return the page envelope described in "Pagination". `/providers` (a small fixed set) still returns a bare array. The frontend mapper also accepts a bare array or `{ "items": [...] }` from an older server and treats it as one complete page.

| Method and path | Returns | Source in runtime |
| --- | --- | --- |
| GET /runtime/status | RuntimeStatus | runtime.mjs, config, storage status |
| GET /session | Session | web session store (new) |
| GET /projects | Project[] | state manager, discovery classifier |
| GET /agents | Agent[] | runtime/agents registry plus task assignments |
| GET /tasks | Task[] | task engine (task.schema.json plus `projectId`) |
| GET /workflow-runs | WorkflowRun[] | workflow engine runs, stages derived from definitions |
| GET /providers | Provider[] | provider list and provider check, without secrets |
| GET /approvals | Approval[] | approval engine (approval.schema.json plus `taskId`, `context`, `auditRef`, `decidedBy`) |
| GET /security/report | SecurityReport | sandbox self-test, doctor, audit verify |
| GET /activity | ActivityEvent[] | keyed audit log, mapped to display events |
| GET /attention | AttentionSummary | approval engine (every pending approval) plus failed checks of the security report |
| GET /tasks/{id} | TaskDetail | task engine, approvals, missions, deliverables |
| GET /tasks/{id}/history | TaskHistoryItem[] (paged) | task state transitions plus audit entries naming the task |
| GET /tasks/graph | TaskGraph | task engine dependencies |
| GET /workflows/{id}/definition | WorkflowDefinition | workflow engine definitions (builtin, company, workspace) |
| GET /missions | Mission[] (paged) | mission records |
| GET /missions/{id}/log | ExecutionLog | normalized mission event log (events.jsonl) |
| GET /deliverables | DeliverableRecord[] (paged) | deliverable store, versions grouped by slug |
| GET /deliverables/{id} | DeliverableRecord | deliverable store |
| GET /deliverables/{id}/versions/{n}/content | DeliverableContent | rendered Markdown of one version in the workspace store |

## Pagination

Every list endpoint answers:

```
{ "items": [...], "page": { "limit": 100, "nextCursor": "eyJ2Ij...Q.Zm9v...", "total": 2107, "truncated": false, "statusCounts": { "READY": 3, ... } } }
```

- `limit`: optional query parameter, an integer from 1 to 500 (digits only), default 100. Anything else answers 400 `VALIDATION`.
- `cursor`: optional, the `nextCursor` of the previous page. `nextCursor` is null on the last page.
- `status`: optional, on `/tasks` and `/approvals` only, a comma separated list of allowlisted statuses (task statuses, or `PENDING, APPROVED, REJECTED, REVOKED, CONSUMED, EXPIRED`).
- Unknown or repeated query parameters answer 400 `VALIDATION`. Error messages are fixed strings: the request is never echoed. Authentication, Host and Origin checks run before validation.
- `total`: number of items matching the query across all pages. `statusCounts` (tasks and approvals): count per status over the unfiltered list, so filter chips can show complete counts.
- `truncated`: false unless a hard cap made some items unreachable. Only `/activity` has one: it pages over the newest 50000 audit entries and says `truncated: true` beyond, instead of dropping entries silently. The former silent caps (2000 items, 300 events) are gone.

Sort orders (total and deterministic, the id breaks ties):

| Endpoint | Order |
| --- | --- |
| /tasks | newest created first (`createdAt` desc, then `id` desc) |
| /workflow-runs | newest started first (`startedAt` desc, then `id` desc) |
| /agents, /projects | `id` ascending |
| /approvals | `PENDING` first, then newest requested first (`requestedAt` desc, then `id` desc) |
| /activity, /tasks/{id}/history | newest first (`at` desc, then `id` desc) |

Cursor format: `base64url(JSON) "." base64url(HMAC-SHA256, first 16 bytes)`. The JSON is `{ "v": 1, "r": list tag, "f": filter, "k": sort key of the last item }`. The HMAC key is random per server process and held in memory only: there is no server-side paging state, and cursors stop working when the server restarts (the client then reloads from the first page). A cursor is at most 512 characters, its key values at most 200 characters each; a malformed, tampered, foreign (another endpoint, filter, task or server instance) or oversized cursor answers 400 `VALIDATION`. The next page starts strictly after the cursor's key, so a removed item never breaks paging and no item appears twice. Items created during a walk that sort before the cursor (newer tasks, newer events) are not part of that walk; they appear when the list is loaded again from the first page. Clients must treat cursors as opaque.

Items are redacted as before; the `page` block is built by the server and is not passed through redaction (it holds counts and the opaque cursor, whose key values are ids and timestamps).

## Attention summary

`GET /attention` is what the Brief, the header bell, the sidebar badge and the Approvals "Pending" section use, so paging can never hide a pending approval or a failed check:

```
{ "pendingApprovals": Approval[], "pendingTotal": number, "failedChecks": SecurityCapability[], "failedTotal": number,
  "truncated": boolean, "limit": 1000, "generatedAt": ISO date }
```

`pendingApprovals` lists every pending approval, newest first, up to 1000; `pendingTotal` is always exact and `truncated` is true when more are pending than listed. `failedChecks` are the `FAIL` capabilities of the security report.

## Control center read models

All read-only, behind the bearer token, with the same Host, Origin, Connection, limits and error format as every other endpoint. Ids are validated after one URL decoding and are never echoed (400 `VALIDATION`); unknown ids answer 404 `NOT_FOUND`. Dot segments (`..`, `%2e%2e`) are resolved by URL parsing before routing and never reach an id. Endpoints without paging refuse any query parameter (400). Every body is redacted like the CLI output, and text written by agents or read from the workspace is terminal-safe (control, format and invisible characters become `?`).

- `GET /workflows/{id}/definition` (id `[a-z][a-z0-9-]{0,79}`): `{ id, name, version, description, source, stages: [{ key, title, kind: "SEQUENTIAL"|"PARALLEL", dependsOn, gate, roles, expectedOutputs, purpose }], stagesTotal, truncated }`. At most 500 stages. `source` is a relative label (`builtin/<file>`, `company/workflows/<file>` or `.bootstrap/workflows/<file>`), never an absolute path. `roles` is the step's agent, `expectedOutputs` its outputs plus its deliverable name, `purpose` its description.
- `GET /missions`: paged (`limit`, `cursor`, no `status`), newest created first. Items `{ id, taskId, title, status, kind, provider, agentRole, readOnly, isolation, reason, errorClass, events, createdAt, startedAt, updatedAt }`. Objectives, context, working directory, process ids and results are never returned.
- `GET /missions/{id}/log` (id `msn-[A-Za-z0-9-]{1,80}`, query `limit` 1 to 2000, default 500, and `cursor`): `{ missionId, lines: [{ seq, at, stream: "stdout"|"system", level, text }], nextCursor, truncated }`. Lines come from the mission's normalized event log (written redacted by the provider adapters, read without following links): agent messages are `stdout`, tool, session and result events are `system` one-line summaries (tool inputs are not returned). The newest `limit` lines are returned, oldest first; `nextCursor` (an opaque signed cursor bound to the mission) pages towards older lines. `seq` is the byte offset of the line in the log, stable while the log grows. One request reads at most 256 KiB of the log; a line longer than that is skipped and `truncated` is true. Each text is at most 2000 characters. A mission without output answers `lines: []`.
- `GET /deliverables`: paged (`limit`, `cursor`, no `status`), most recently updated first, one item per deliverable.
- `GET /deliverables/{id}` (id `dlv-[A-Za-z0-9-]{1,80}`): `{ id, name, kind: null, status, latestVersion, taskId, taskTitle, workflowRunId, stageKey, projectId, producedBy, missionId, createdAt, updatedAt, versions: [{ version, status, createdAt, producedBy, missionId, summary: null, contentType: "text/markdown", sizeBytes: null, sha256 }], versionsTotal }`. Versions newest first, at most 100.
- `GET /deliverables/{id}/versions/{n}/content` (n `[1-9][0-9]{0,5}`): `{ deliverableId, version, contentType: "text/markdown", text, truncated, sizeBytes }`. At most 512 KiB is returned (`truncated: true` beyond, cut on a character boundary). Content with a NUL byte answers 415 `UNSUPPORTED_MEDIA_TYPE`. A missing file answers 404; a file or store that is a link, or a store outside the project, answers 500 `INTEGRITY` without content.

Deliverables model: the runtime stores one record per version (`DeliverableStore`, collection `deliverables`). A deliverable is the group of versions sharing a slug. Its `id` is the id of its first version; every version id of the group is accepted by `GET /deliverables/{id}` and the content endpoint (task detail lists version ids). `stageKey` is the workflow step that created the task, `missionId` comes from the version's recorded evidence when present (else null), `sha256` is the store's hash of the canonical JSON content (not of the Markdown view). Content is the rendered Markdown view `<root>/.bootstrap/deliverables/<slug>/v<n>.md`: the path is rebuilt from the stored slug (`[a-z0-9-]`, checked) and the version number, must match the stored file name, is confined to the workspace store (no link in any component, store resolved inside the project) and is opened with `O_NOFOLLOW`. The API never writes deliverables.

## Task detail, history and graph

- `GET /tasks/{id}`: `{ task, dependsOn, upstream, upstreamTruncated, blocks, downstream, downstreamTruncated, approvals, missions, missionsTotal, deliverables, comments, commentsTotal, acceptanceCriteriaStatus, intervention, notTracked }`. `task` is the Task read model plus `validation { status, requirements }`, `maxRetries`, `gate`, `deliverable`, `files` (at most 50), `completedAt`, `blockedReason`. `dependsOn` and `blocks` are direct links; `upstream` and `downstream` are transitive (with `depth`, at most 200 each). A dependency id that names no task is returned with `missing: true`. `approvals` are those bound to the task (`context.taskId`), `missions` the 20 latest (status, provider, kind, failure reason), `deliverables` the deliverable records (name, version, status, producer; never their content). `comments` are the task's comments and decisions `{ id, kind: "comment"|"decision", text, by, at }`, oldest first, at most the 200 newest (`commentsTotal` gives the full count). Comment text is untrusted plain text: it is cleaned of control characters, capped at 2000 characters and redacted when it is written, and clients must render it as text, never as HTML. A decision records what was decided; it is not an approval and grants nothing. `acceptanceCriteriaStatus` has one entry per acceptance criterion `{ index, criterion, status: "PENDING"|"MET"|"NOT_MET", by, at, note }` (0-based `index`; a status recorded for a criterion whose text later changed no longer applies, so it reads `PENDING`). This status is informational and never changes `validation`. `intervention` is `null` unless the task is `BLOCKED` waiting for an approval request; then it is `{ kind: "approval", approvalId, found, status, action, target }` (`found: false` when the id names no stored request). `notTracked` is kept for compatibility and is now an empty list. Task inputs and results are never returned. Annotations are written only through the CLI (`bootstrap task due`, `bootstrap task comment`, `bootstrap task criterion`), never over HTTP.
- `GET /tasks/{id}/history`: paged (`limit`, `cursor`), items `{ id, at, kind: "transition"|"audit"|"comment", from, to, by, reason, type, category, severity, message }`. A `comment` item is a comment or decision on the task (`type` is `comment` or `decision`, `message` its text, at most 300 characters). Cursors are bound to the task.
- `GET /tasks/graph`: `{ nodes, edges, missing, hiddenEdges, focus, depth, total, truncated, limit: 500 }`. Edges go from a dependency to the task that needs it. Over 500 tasks, unfinished tasks are kept first (newest first) and `truncated` is true. `?focus=ID&depth=N` (N from 1 to 5, default 2; `depth` needs `focus`) returns one task's neighbourhood in both directions. `hiddenEdges` counts links to tasks outside the returned nodes. Each node also carries `dueAt` and `interventionApprovalId`. Cycles are not stored by the runtime (it refuses them on creation); the client still detects and marks them.
- Ids must match `task-[A-Za-z0-9-]{1,80}` (400 `VALIDATION` otherwise, the id is not echoed); an unknown id answers 404.

### Types (summary)

```ts
RuntimeStatus { version; available: boolean; storage: 'sqlite'|'file'|'unknown';
  interactionModel: 'CLI_FIRST'|'AGENT_FIRST'|null;
  capabilities: { events: boolean; approvalDecisions: boolean };
  warnings: string[]; checkedAt }
Session { authenticated: boolean; principal: string|null; expiresAt: string|null }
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
  taskIds; agents; dependsOn; gate? }[]; validation: { rule; status: Verification; detail? }[]; blockers; startedAt; updatedAt }
Agent { id; name; domain; mission; status: 'ACTIVE'|'IDLE'|'INACTIVE'; requiredCapabilities; provider;
  assignedTaskIds; recentResults: { taskId; status; at }[] }
Provider { id; name; kind: 'ai'|'agent'; availability: 'AVAILABLE'|'UNAVAILABLE'|'NOT_CONFIGURED'|'UNKNOWN';
  version; auth: 'AUTHENTICATED'|'NOT_AUTHENTICATED'|'NOT_REQUIRED'|'UNKNOWN'; capabilities: string[];
  selectionPolicy; activeMissions: number|null; limitations: string[] }
Approval { id; status; action; class: 'READ_ONLY'|'LOCAL_WRITE'|'SENSITIVE'|'DESTRUCTIVE'|'EXTERNAL';
  target; environment; scope; requestedBy; requestedAt; expiresAt; taskId; context; auditRef; decidedBy;
  integrity: 'VALID'|'TAMPERED'|'UNKNOWN' }  (signature check of the stored record; the UI warns on TAMPERED)
SecurityReport { capabilities: { id; name; area; status: 'PASS'|'FAIL'|'SKIP'|'UNKNOWN'; detail; verifiedAt }[];
  knownVulnerabilities: string[]; residualRisks: string[]; selfTestAt }
ActivityEvent { id; type; category; severity: 'info'|'warning'|'error'|'critical'; securityCritical; message; subject; at }
```

`auth` must be `AUTHENTICATED` only when the server actually verified it (for example a successful provider check), otherwise `UNKNOWN`. Security capability ids expected by the UI: `sandbox`, `egress-proxy`, `filesystem-isolation`, `env-allowlist`, `workspace-manifest`, `approval-broker`, `approval-identity`, `keyed-audit`, plus any provider specific checks.

## Command endpoint: approval decision

```
POST /approvals/{id}/decision
Headers: X-Bootstrap-Intent: approval-decision
Body: { "decision": "APPROVE" | "REJECT", "reason": string (3..500) }
200: Approval (the state after the decision, as stored)
401, 403, 404, 409 (already decided or expired), 422 (validation)
```

Requirements before `capabilities.approvalDecisions` may be advertised as true:

1. The web channel is registered as a trusted approval channel in the approval broker, with its own signing path, so the signature and audit entry are identical in strength to the CLI.
2. The authenticated principal is a human operator, never an agent session; enforced server side.
3. Decisions are bound to the approval's task, target, action and expiry exactly as today.
4. Re-authentication or a second factor for `DESTRUCTIVE` and `EXTERNAL` classes (recommended).

The frontend sends nothing unless both `capabilities.approvalDecisions` and `session.authenticated` are true, and it displays only the state returned by the server.

## Real-time events

```
GET /events  (text/event-stream, same session cookie)
data: { "id": string, "type": RuntimeEventType, "at": ISO date, "subject": string|null, "data": object }
```

Event types: `runtime.status.changed`, `agent.started`, `agent.completed`, `agent.failed`, `task.created`, `task.status.changed`, `workflow.started`, `workflow.progress.changed`, `workflow.completed`, `approval.requested`, `approval.resolved`, `security.alert.created`, `provider.status.changed`.

The frontend opens the stream only when `capabilities.events` is true, ignores unknown types, reconnects with exponential backoff (capped at 30 s), and refetches read models on each event. Event payloads are treated as untrusted text.

## Missing backend contracts (to implement in the runtime, with authorization)

1. An HTTP server bound to localhost, serving the endpoints above. DONE for the read endpoints (`bootstrap serve`).
2. A web session and authentication service (no secrets in the browser).
3. A trusted web approval channel in the approval broker.
4. An event bus in the runtime core feeding the SSE stream (the core has no event emitter today; the audit log is the closest source).
5. Read model additions: `projectId` on tasks, per-run stage status, agent status and workload, provider availability and auth status, a structured security report. DONE in the API layer (derived at read time, nothing persisted). Isolation capabilities (`sandbox`, `egress-proxy`, `filesystem-isolation`, `env-allowlist`, `workspace-manifest`, `approval-broker`) are reported `UNKNOWN` because the read-only server does not run the sandbox self-test.
6. A settings API, if web editing of settings is ever wanted (not proposed now).
