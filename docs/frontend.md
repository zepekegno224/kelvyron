# Web frontend

The web frontend in `frontend/` is a supervision interface for the KELVYRON Runtime. It is an additional interface: the CLI remains the primary and fully functional control surface. The runtime serves a local HTTP API (`kelvyron serve`, see `docs/frontend-api-contract.md`). A human signed in with a passkey can also act, and only on these: decide approvals (confirmed with the passkey; see "Fewer passkey prompts" for the decision window), create objectives and start or pause the autopilot of a run, start, follow up and cancel missions and task runs, answer the questions agents ask, request changes on a plan or on delivered work, and change provider keys and a closed list of provider settings (each change confirmed with the passkey). Everything else stays read only (usage, audit, decisions, policies, security and the rest are only shown), and the read-only bearer token used by the dev proxy can never act. Security design: `docs/security.md`, "Web authentication and decisions".

## Stack

React 19, TypeScript, Vite, Tailwind CSS 4, React Router 7, lucide-react, self-hosted Inter and JetBrains Mono (`@fontsource-variable`, bundled by Vite, so the CSP needs no font CDN). Tests: Vitest, Testing Library, jsdom. The frontend has its own `frontend/package.json` and does not change the zero dependency runtime.

## Running

```
cd frontend
npm install
npm run dev:demo     # demonstration data, clearly labeled on every screen
npm run dev          # live mode: talks to /api/v1 (set KELVYRON_API_TARGET to proxy to a runtime API)
npm run typecheck
npm test
npm run build        # live build; npm run build:demo for a demo build
```

Mode is chosen at start or build time with `VITE_KELVYRON_MODE` (`demo` or anything else for live). It cannot be switched from the browser. Live mode is the default.

## Live mode

1. Start the API (bound to 127.0.0.1 by default), from any folder:

   ```
   kelvyron serve --no-project --port 7878
   ```

   It shows every project registered on this machine (`kelvyron init` in a folder registers it). Started in a project folder without `--no-project`, it also serves that project by default.

   It writes a new random bearer token to `"${KELVYRON_HOME:-$HOME/.kelvyron}/api/token"` (mode 0600) at each start and prints only the file path, never the token. Stop it with Ctrl+C (the token file is removed).

2. Start the frontend with the dev proxy pointed at it:

   ```
   cd frontend
   KELVYRON_API_TARGET=http://127.0.0.1:7878 KELVYRON_API_TOKEN="$(cat "${KELVYRON_HOME:-$HOME/.kelvyron}/api/token")" npm run dev
   ```

   The Vite proxy adds the `Authorization` header on the server side. The token never reaches the browser bundle, `localStorage` or cookies. Requests stay same origin (`/api/v1` through the proxy); the API sends no CORS headers and accepts only loopback `Host` and `Origin` values.

Live mode shows the runtime status, project, tasks, workflow runs and stages, agents, providers (as of their last check), approvals, the security report, the audit activity and usage. Real-time events come from `GET /events` (SSE) when `capabilities.events` is true. If the stream cannot be opened (the page was opened before the sign-in, or the runtime is restarting), the client tries again with a growing delay (at most 30 seconds) instead of giving up, so live updates start once signed in. While no stream is open, every page refreshes its data every 30 seconds (`FALLBACK_REFRESH_MS`, `src/app/providers.tsx`), and when the stream comes back after a break one refresh catches up with what happened meanwhile.

3. Or open the built UI served by the runtime itself: `npm run build` in `frontend/`, then `kelvyron serve` serves `frontend/dist` at `http://localhost:7878/` (same origin as the API, strict CSP, no token in the browser). Open it as `localhost`, not `127.0.0.1`: passkeys are bound to the RP id `localhost` and the allowed origins are `http://localhost:PORT` and `http://localhost:5173` by default.

   **Its own address, apart from other local apps.** A browser keeps one cookie jar for `localhost` whatever the port, so the cookies of every app you run on localhost come with each request to KELVYRON (and its session cookie goes to them). To keep it apart, open it under its own name, `http://kelvyron.localhost:7878/`: browsers resolve every `*.localhost` name to the loopback address themselves (RFC 6761) and give it its own cookies. In the global config (`$KELVYRON_HOME/config.json`):

   ```json
   { "security": { "web": { "rpId": "kelvyron.localhost", "origins": ["http://kelvyron.localhost:7878"] } } }
   ```

   Restart `kelvyron serve` (it prints `Web UI: http://kelvyron.localhost:7878/`), run `kelvyron web enroll` and enroll a passkey on that address. A passkey belongs to its RP id: browsers refuse `localhost` as the RP id of `kelvyron.localhost`, so the passkey enrolled for `localhost` does not sign in there, and with this RP id signing in at `http://localhost:7878` no longer works (reading with the token still does). The server serves a `.localhost` name only when it is one of the allowed origins (any other name gets 421, DNS rebinding), and warns at start when the RP id does not fit the origin. Add `http://localhost:5173` to the origins if you use the dev server.

### Signing in and acting

- Sign in (`/login`, also from the header session menu): "Sign in with a passkey" (WebAuthn, user verification required). First time: run `kelvyron web enroll` in your own terminal, type the one-time code and your approver passphrase in "Enroll a passkey", then confirm on the authenticator. The TOTP form (code plus passphrase) appears only when `kelvyron web totp enable` was run. Sign out from the header. After sign-in the page follows `?next=` (same-app paths only).
- Approvals: the detail shows "What you approve" (`src/components/approvals/ApprovalSubject.tsx`), read by the runtime from the targeted task or run: for an agent run, the task with its objective, agent and configured provider, whether it can change files, the files in scope, the deliverable, the criteria and the run; for a mandate (`run.autonomy`), the run, its workflow, objective, task count and budget, and what the agents may and may not do. The decision panel (Approvals page) has Approve and Reject for a pending request and Revoke for an approved one, a reason, and for approvals a validity (15 minutes to 24 hours) and a number of uses (1 to 10). "Approve" first asks the runtime to prepare the confirmation, then shows a dialog listing exactly the fields the passkey will sign, checks in the browser that the passkey challenge is the SHA-256 of those fields, and only then offers "Confirm with passkey". Disabled states explain why: demo mode, API unavailable, decisions turned off, not signed in (with a sign-in link), no passkey enrolled, or a TAMPERED record.
- Mission console (`/missions/:missionId`, linked from task drawers and mission ids): status, live output (`mission.output` events resuming after the last line read), a follow-up form (only when the mission is finished and resumable; each follow-up runs as a new mission and may need its own approval, shown with a link), and Cancel with a confirmation. A running agent is not interrupted; when it needs a decision it stops and asks, and the question is answered on its task (below). The result block an agent ends with (raw JSON, cut by the runtime) is not shown in the output: a line says the result came back, and once the mission is finished a **Result** card shows the deliverable this mission saved for its task, formatted (`src/components/missions/MissionResult.tsx`). Provider events read as sentences ("finished (3 turns, 66 s)", "provider usage limit: not reached").
- Starting and following tasks: see "Task runs" below.
- Providers (`/providers`): "Check now" (`POST /providers/check`) checks every provider; the page makes one check by itself, once per visit, when a signed-in person opens it and one provider was never checked or not for an hour. The read-only access and the demo never check. The card of an agent CLI shows when its login ends, and in the last day the command that renews it. A Configuration card lists every provider with detected, authenticated and method (from the last check) and the key state (set in the environment, stored with its last 4 characters and update time, or not set; never the key). Signed in, you can save, replace or remove an AI provider key and change the editable settings; each change opens a dialog showing what the passkey signs (for a key: its length, last 4 characters and SHA-256, never the key itself) and is sent only after "Confirm with passkey". The key field is a password field, cleared after each attempt.
- Agent question (task drawer, `src/components/tasks/TaskRun.tsx`): when an agent stopped to ask the person something instead of guessing, the task shows the question in place of the start button and, to a signed-in person, a form; **Answer and resume** sends `POST /tasks/{id}/answer` and links the new mission (or the approval it needs first). Without a session it shows the terminal command `kelvyron task answer`. Once answered, the question and the answer stay visible. Questions also appear first in what waits for you ("Agent question"). When the question names files outside the task (`filesNeeded`), they are listed with a box, unchecked, that allows them with the answer.
- Review of a task (`src/components/tasks/TaskReviewPanel.tsx`), in the task drawer and under "Now" on the page of the objective: why the task waits for a person, what the agent says it did, the files to read first, everything the last run changed, what was already asked, then **Accept this result** (passkey, `POST /tasks/{id}/accept`) and **Send back with this comment** (`POST /tasks/{id}/send-back`). The terminal command is shown only for what the page cannot do. Each file opens on what changed in it (`src/components/tasks/FileChanges.tsx`, `POST /tasks/{id}/change`), for a signed-in person; the first 5 files to read are open. The files that were opened are sent with the acceptance, and a file that changed since is read again.
- Session gate (`src/app/SessionGate.tsx`): every page but the sign-in page needs a session. When it is missing or has expired, the page gives way to the sign-in page (`/login?next=<the page>`), which brings the person back after signing in; nothing of the page is shown or read meanwhile. With workspaces the sign-in page is the server's, outside any project: a project page (and its own sign-in address, `/p/<id>/login`) opens `/login?next=/p/<id>/<page>` with a page load, without the project navigation, and signing in loads the project page again. A refused session reads "Signed out" in the header, not "Runtime unreachable", and the live stream badge is hidden meanwhile. The session is checked when a page opens, whenever the runtime refuses it (401), right after the time the runtime said it ends (the sooner of `idleExpiresAt` and `expiresAt`; checked again because any request pushes the idle expiry back), every minute while the tab is visible, when the tab becomes visible or gets the focus again, when the page comes back from the browser cache, when the network comes back and when the live stream drops. Once it has ended, every page reloads its data, so the header no longer shows the person as signed in. An unreachable runtime is not a sign-out (the pages say so). The read-only token of the dev proxy counts as a session. The runtime itself refuses every read without a session: the gate makes the interface follow.
- Usage (`/usage`): totals (calls, input, output and cache tokens, cost reported by providers, KELVYRON estimate), budget alerts near or at a cap, budgets against actuals with a meter, two single-measure bar charts (tokens, reported cost) and the full table, grouped by day, provider, task, mission, model or project over the last 7, 30 or 90 days. "not reported" is shown wherever the runtime sends null; reported cost and estimates are never mixed.

### Task runs

The task drawer (`TaskInsight`) opens with a Run block (`src/components/tasks/TaskRun.tsx`), and the Control center inspector on the Execution facet shows the same block in `ExecutionDetail`, followed by the earlier runs:

- `TaskRunControl` is always shown when the runtime reports `startability` (any status, not only READY or BLOCKED). The button is labelled by what will happen: "Start task", "Start mission", "Start (read-only Claude Code mission)" when the analysis runs on an agent subscription, "Retry task" for a FAILED task within its retry budget (the same request is offered as a Retry button where a failed task is reported: Home, under "Other work waiting for you", and the next step of an objective; `RetryTaskButton`), "Request the decision" for a gate. When the task cannot start, the button is disabled and described (`aria-describedby`) by the runtime's precise reason: the unfinished dependencies (each a button that opens that task), the pending approval (link), already running, in review, retries used up, CLI-only executors, with the CLI command. Also disabled, with a reason, in demo mode, without the `taskRuns` capability, and for the read-only token (with a sign-in link). Before starting, "Will run with ..." names the executor, the provider and why (`executionPlan`). A refused start (409 `NOT_STARTABLE`) shows the reason and the blocking tasks from the answer; the outcome of a start (approval needed with its link, running, finished) is shown below.
- `ExecutionPanel` is the live run: "Running with Ollama qwen3:8b, attempt 2 of up to 6, 1 min 30 s" (elapsed time ticking every second), or "Running as a read-only Claude Code mission" with a link to the mission; why this executor and provider were chosen; "Cancel run" (human session and `executionCancel` only; disabled with the reason when the run belongs to another process, such as `kelvyron run` in a terminal); and the outcome history, one line per attempt (provider, model, role, succeeded, invalid output, failed or cancelled, duration, error class, short error). A finished run states its outcome (finished, failed, cancelled, stopped before running with the approval link, interrupted).
- Freshness: the drawer refetches on every live event without blanking (execution progress events arrive at each attempt), and polls every 5 s while a run is under way and the event stream is not open. `useAdapterQuery` (Control center) also keeps the last answer while refreshing the same key.
- The Execution facet's summary card lists the AI runs in progress (`GET /executions?status=RUNNING`, provider, model and attempt), each opening its task.
- Adapter: `startTaskMission` (POST /tasks/{id}/run), `cancelExecution` (POST /executions/{id}/cancel, intent `mission`, CSRF), `pageExecutions`. Mappers: `mapExecution`, `mapStartability` (whitelisted fields, ids validated, display text through `visibleText`); `ApiResponseError.startability` carries the structured reason of a 409. The demo adapter starts and cancels nothing. Tests: `frontend/tests/c217-task-runs.test.tsx`.

## Architecture

- `src/types`: domain read models aligned with `schemas/*.schema.json`, and the real-time event contract.
- `src/services/api`: the `RuntimeAdapter` interface, the HTTP adapter, error types and mappers from untrusted JSON to domain types (whitelisted fields only, unknown values become `UNKNOWN`).
- `src/services/demo`: the isolated demo adapter and its data. It never executes anything, refuses approval decisions and emits no live events.
- `src/services/events`: SSE client with reconnection, only used when the runtime advertises events.
- `src/app`: app root, routes, grouped navigation, runtime context, theme context (`theme.tsx`).
- `src/components`: layout (shell, sidebar, header, demo banner, command palette), shared components (status badge, card, data table, filters, detail drawer, states), workflow stage graph, approval cards and decision panel.
- `src/utils`: pure helpers. `brief.ts` derives every Home section (`buildBrief`, a name kept from the former Brief page), its plain-text export (`briefToText`, built from data, complete lists, no button labels) and the decision order used by the Home decision queue. `attention.ts` (`needsAttention`) is the single count of what needs a person (pending approvals plus failed safety checks), used by the header bell, the sidebar and Home.
- `src/pages`: Home, Objectives (list and one objective), Control center, Projects, Workflows, Workflow run, Tasks, Agents, Approvals, Security, Activity, Audit, Decisions, Policies, Providers, Usage, Settings, Sign in, Mission console, Workspaces (the list of projects at `/`) and Not found.
- `src/services/auth/webauthn.ts`: base64url, canonical JSON, the binding digest and the conversion to and from `navigator.credentials` (no dependency, nothing stored).

## Navigation

The sidebar has 16 entries in four groups (Sign in and Mission console are routed pages without an entry) (`src/app/navigation.ts`):

| Group | Entries |
| --- | --- |
| Pilot | Home, Objectives, Control center |
| Manage | Projects, Workflows, Tasks, Agents |
| Govern | Approvals, Security, Activity, Audit, Decisions, Policies |
| System | Providers, Usage, Settings |

Pilot holds the two pages an operator lives in: Home says what needs a person now, the Control center shows how work moves from plan to result. Manage holds the directories (lists to search, filter and page). Workflows is the searchable list of every run, and each run has its full page (`/workflows/:runId`) with a prominent link into the Control center; Tasks stays as the ticket list and Kanban (triage by status, priority, agent) and links its dependency map into the Control center. Tasks no longer draws the dependency graph. Executions and Deliverables have no entry: they are facets of the Control center.

Home (`/p/<project id>/`, the first page of a project) merges the former Brief, Console and Overview pages. It uses the full content width (the 1680px cap of other pages does not apply): a summary band (summary sentence, copy as text and print), then a real tab bar (WAI-ARIA tabs: `tablist`, `tab`, `tabpanel`, `aria-selected`, `aria-controls`, roving tabindex, Left, Right, Home and End) with one tab per section, ordered by urgency, with counts. Only the selected panel is shown, full width, with its content spread over columns on wide screens; there are no anchor links and no scrolling to sections. The bar scrolls sideways on phones. The active tab lives in `?tab=` (`needs`, `projects`, `changes`, `next`, `agents`, `health`), checked against a `Map` allowlist: any other value, `constructor` and `__proto__` included, opens the first tab. Print shows every panel (print CSS overrides `hidden` on tab panels) and "Copy as text" is built from data, so both always cover all sections. "Needs you now" splits into the decision queue and the blocked or unverified lists from xl. "Needs you now" comes first: decision figures (decide now, high risk, soonest expiry, blocked work), the pending requests from `GET /attention` highest risk first (risk class, plain-language risk, scope, request time, linked task, a link to decide on the Approvals page), failed safety checks, capabilities not verified, and work waiting on a person or blocked. Then where projects stand, what changed since the last visit, what comes next, agents and resources (with work figures linking to Projects, Agents and Tasks), and runtime, security and providers (availability, version, storage, live events, web approvals, warnings, security counts per result, provider availability). Partial data is shown section by section; the whole page errors only when nothing can be read.

Workflows (`/workflows`): the paged list of runs with search and status filter; a row opens the run page. The run page (`/workflows/:runId`, `src/pages/WorkflowDetailPage.tsx`) shows everything about one run with every section open: header (name, status, run and definition ids) with a prominent "Open in Control center" link (`/control?facet=process&run=ID`), project, current stage, progress, start, update and blockers, stages and dependencies (the process map itself is in the Control center) (stepper and timeline, every stage expanded), agents per stage, validation results, the process template (or the honest gap), the run's tasks and its execution events. The id is validated; an invalid one leads back to the list, an unknown one says "Workflow run not found".

| Route | Shows |
| --- | --- |
| `/workflows` | Run list |
| `/workflows/:runId` | Run page (invalid id: `/workflows`) |
| `/workflows?run=ID` | Redirects to `/workflows/ID` (invalid id: the list) |
| `/control?facet=process&run=ID` | The same run in the control room |

Objectives (`/objectives`, `src/pages/ObjectivePage.tsx`, logic in `src/utils/objective.ts`) is where to follow what you asked for. The list shows each run with its objective, a dot per phase and what it needs now; those waiting for a person come first and finished ones are folded under "Finished". One objective (`/objectives/:runId`, also reached with "Objective view" on the run page) shows, top to bottom:

- the objective as written, the run's status and links to the run page and the Control center;
- Now: the one thing that matters, most urgent first. A decision to take (which gate, the text to read before deciding, such as the plan or the proposed task list, and the decision itself with its passkey step), a result to review, a failure, a paused autopilot, what KELVYRON is working on, or that it is delivered. The equivalent terminal command is given when a person acts;
- the autopilot of the run (the same control as on the run page);
- the journey: Understand, Plan, Tasks, Work, Acceptance for an objective-delivery run (any other workflow shows its own stages), each done, in progress, waiting for you, failed or not started. A phase opens its steps, who approved its gate and what the AI wrote. A phase with a gate says who decides it, or decided it (`byAgents` in `src/utils/objective.ts`): once there is an approval, the one who gave it; before that, the agents under an active mandate, for the gates they deliberate on (the plan gate and the acceptance), and the person otherwise, also when the agents did not agree;
- the work: the tasks created from the approved list, with their description, agent, what they start after and their result (the document a task wrote or, without one, what its result says it did).

For an objective-delivery run the journey has four phases: Understand, Plan and tasks, Work, Acceptance. The one decision before the work ("Approve the plan and its tasks") shows both the plan and the proposed tasks to read first.

Objectives from the web: the Objectives page has a **New objective** form (`src/components/workflows/NewObjective.tsx`). When it opens it asks whether the project folder has the latest version of its git remote, and shows what is missing before the start (`POST /objectives/folder`, docs/objective-delivery.md). It also says when the login of Codex is about to end, when it opens and again when it is sent (`POST /objectives/logins`). The form comes with "Let the agents decide between themselves", checked by default. Checked, the page shows what the passkey signs (the objective's SHA-256 and length, the budget, 7 days) after checking it, then the passkey confirms the mandate (no prompt inside the decision window); unchecked, the run starts and the person decides at each gate. In daemon mode (separate approver identity) nothing is signed before the objective exists: the run is created with the mandate pending, and the Objective page asks "Let the agents decide for this objective?" with the usual decision (approve with the passkey, verified by the approval daemon, for 7 days; or reject to decide each step), after which the run starts. The Objective page shows the mandate ("The agents decide between themselves", with **Take back the decisions**, which revokes it with the passkey), how the agents deliberated at each gate (critiques, revisions, escalation), and, while the plan and its tasks wait for a decision, **Request changes**: a comment sent to the author instead of rejecting (`src/components/workflows/Deliberation.tsx`). While the delivered work waits for acceptance, **Request changes** sends it back to the agents with a comment and the delivered tasks to redo, all ticked at first (`redoable` in `src/utils/objective.ts`).

Fewer passkey prompts (in-process approver mode, where web decisions need `security.web.allowInProcessDecisions` set to true in the global config; it is off by default): within `security.web.decisionWindowMinutes` (default 15) of a passkey sign-in or decision, Approve on a SENSITIVE request decides at once, without the confirmation step or the authenticator; destructive and external requests always show the signed fields and ask for the passkey. Approving needs no typed reason (a default one is recorded); rejecting and revoking still do. The Approvals page offers "Approve all N" for the pending requests that are not destructive (at most 20, `src/components/approvals/BatchApprove.tsx`): one confirmation signs the exact list.

A finished run reads "Delivered and accepted" only when its acceptance step completed (objective delivery). Other runs, such as software delivery, have no such step: they read "Delivered", say that nobody accepted the result, and show the latest review open, to read before using it.

A task named on this page opens in a side panel on the same page (`?task=` in the address, the same panel as on Tasks), with its description, its latest result and the rest of its detail, instead of leaving the page.

What an agent or the AI wrote is laid out for reading (`src/components/shared/RichText.tsx`, used through `DeliverableReader.tsx`): Markdown headings, paragraphs, lists, tables, quotes and code, and JSON as labelled fields and lists. A "Raw text" switch shows the text exactly as stored. Everything is rendered as text nodes: markup in the content is never interpreted and only http(s) links are clickable. The same reader shows the latest result first in a task's detail, and the content of a deliverable in the Control center.

Govern, besides Approvals, Security and Activity, holds three read-only pages (`src/pages/AuditPage.tsx`, `DecisionsPage.tsx`, `PoliciesPage.tsx`; endpoints in docs/frontend-api-contract.md, "Visible governance"):

- Audit (`/audit`): the integrity of the chained log first (intact or broken at entry N with the reason, signed, anchored, last entry, older unsigned entries, a "Check again" button; the same check as `kelvyron audit verify`), then the log newest first with its position, type, actor and time. Each entry's data opens as plain text with its hash and the previous hash. Type and actor filter on the server; the search box filters the loaded entries and says so.
- Decisions (`/decisions`): decisions (kinds ending in `-decision`, recorded for example when a person approves a plan) and the rest of the operational memory, with status (verified entries are the only ones agents receive as context), who stated it (a decision of the agents names them and the mandate), who verified it, the approval, run and task it came from, and its history. Views All, Decisions and Operational memory; status chips filter on the server with complete counts.
- Policies (`/policies`): the risk classes with what each means and whether it needs a person, the rules (an unlisted operation is Sensitive, Destructive operations can never be pre-authorized, what is pre-authorized), and every operation with its class and approval, filterable by class. The same table as `kelvyron policy list`.

Old addresses redirect with their query string kept (`src/app/router.tsx` `REDIRECTS`, plus `WorkflowsPage` and `TasksPage`). Every id is validated again by the page that reads it.

| Old address | Leads to |
| --- | --- |
| `/brief`, `/overview`, `/console` | `/` |
| `/control/workflows` | `/control?facet=process` |
| `/control/dependencies` | `/control?facet=dependencies` |
| `/control/executions`, `/executions` | `/control?facet=execution` |
| `/control/deliverables`, `/deliverables` | `/control?facet=deliverables` |
| `/workflows?run=ID` | `/workflows/ID`, other parameters kept (an invalid id is dropped and the list is shown) |
| `/tasks?view=dependencies` or `?view=graph` | `/control?facet=dependencies`, keeping `task`, `focus`, `depth`, `scope`; an open ticket `id` becomes `task` |
| `/control?facet=workflows` or `facet=executions` | the Process or Execution facet (earlier facet names) |

Tasks: a cross-cutting view of every task (read only, except the Run block of the drawer and the answer to an agent question) with two modes, chosen with `?view=` (`list`, the default detailed list; `kanban`). A "Dependency map in the Control center" link opens the Dependencies facet with the open ticket and agent filter. The search (`?q=`), the open ticket (`?id=`), the status (`?status=`, filtered on the server), the agent (`?agent=`), the priority tier (`?priority=high|medium|low`) and "blocked only" (`?blocked=1`) live in the URL. The agent filter is the shared `?agent=` selection and is validated the same way. Without a search or client filter, status chips show the server's complete counts; with one, the matches among the loaded tasks. The ticket list uses a roving tabindex (one row in the Tab order, arrows, Home and End move, ArrowDown on a group header enters that group), across every loaded page. Opening a dependency from the drawer offers a "Back to" link to the ticket it came from.

- Detailed list: tickets grouped by status, with "Blocked: reason" and "Blocks N" on rows.
- Kanban: one column per status, display only (no drag and drop: statuses change in the runtime). Columns scroll horizontally on small screens; cards are buttons that open the drawer.
- Dependency graph (shown by the Dependencies facet of the Control center): an SVG layered layout (`src/utils/taskGraph.ts`, no dependency library), dependencies on the left, drawn on the control room canvas (pan, zoom, minimap). Focus mode (`F` on a node or "Focus on the selected task"). Focusing or hovering a node highlights its upstream and downstream paths. Arrow keys move (Left to a dependency, Right to a dependent, Up and Down within a layer), Enter selects. Cycles and missing dependencies are marked and announced. The Text view shows the same graph as nested lists. Over 500 tasks the graph says so and offers focus mode.
- Drawer (`TaskInsight`, from `GET /tasks/{id}`): a Run block first (start control with its reason, live run panel, last run; see "Task runs"), then "Why this task is blocked" computed by the pure `explainTask` from real causes (unmet dependencies with the transitive root causes, missing dependencies, a pending approval, a human review or gate, a failed validation, a failed mission, an unavailable provider, an exhausted retry budget, or the raw recorded reason). Each reason that needs a person is marked "Intervention needed" with the equivalent CLI command (`kelvyron approval grant`, `kelvyron task review`, `kelvyron task retry`, `kelvyron task unblock`, `kelvyron mission show`, `kelvyron provider check`). Also: the due date (overdue in red, "None set" without one), "Blocks N tasks" with the downstream list, the acceptance criteria with their status (met, not met, pending; informational, it does not change validation), comments and decisions (newest 200, with the full count), validation and attempts, missions, deliverables, approvals and the paged change history. Due dates, comments and criteria are written from the CLI (`kelvyron task due`, `kelvyron task comment`, `kelvyron task criterion`).
- The intervention line at the top uses the attention summary (same source as Home and the header) plus the server count of tasks in review.

## Control center

One page, `/control`, to supervise work from plan to result: how the workflow is built, how its tasks depend on each other, which agents act, how executions progress and what they produce. Read only, except the task run block of the inspector on the Execution facet (start a task, cancel a run; see "Task runs"); other changes go through the other pages or the runtime CLI. Code: `src/pages/ControlCenterPage.tsx`, `src/components/control` (canvas renderer in `src/components/control/room`, facets in `src/components/control/facets`), `src/components/workflows/RunPanels.tsx`, read models in `src/types/control.ts`.

### A visual control room

The Control center is a supervision room. The current facet's visual takes the whole screen as a pan and zoom canvas, state is read on the canvas itself, and everything else floats over it or slides in on demand.

```
+-sidebar-+-header (app, slim)---------------------------------------------------------------+
| icons   | [Control center] [Process|Dependencies|Execution 1|Deliverables]   [Run v | search | Run details | Text view | ?] |
|  rail   | [1 running] [2 blocked] [2 awaiting approval] [0 failed]  [Following: Software delivery x]                 |
|         | [Run status card: name, status, stage, progress, blockers, gaps]                                           |
|         |                                                                                                            |
|         |   (Start) -> [Discover] -> [Plan] -> [Gate] - -> [Implement*] - -> [Verify] - -> [Review] - -> (End)       |
|         |                 full-bleed canvas on a navy plotting grid; pan, zoom, keyboard                    [Inspector |
|         |                                                                                                    slides in |
|         | [Legend]   [Latest events | newest event, one line]                         [minimap] [+ 66% - fit]  from right] |
+---------+------------------------------------------------------------------------------------------------------------+
```

- Focus layout. On `/control` the sidebar collapses to an icon rail on wide screens (labels stay as accessible names and tooltips; the phone drawer is unchanged) and the page drops its padding and width cap, so the canvas fills everything below the app's slim header. Keeping the global header and rail, rather than hiding them, keeps the rest of the app one click away and the skip link, search and notifications in place. `NavItem.layout: 'room'` turns this on (`src/app/navigation.ts`, `AppShell`, `Sidebar compact`).
- Canvas. Process: the selected run as a process map (stages as nodes in dependency columns, Start to End). Dependencies: the task graph with waves ("can start now", "wave 2") and blockers ("holds 3", hatched) on the nodes. Execution: live work mapped on the run's process (or on the task graph without a run): running work pulses, agent initials sit on each task, edges feeding running work flow, idle and finished work is dimmed. Deliverables: document markers with a count placed on the task (and so the stage) that produced them.
- One glass HUD. Row 1 holds the title, the facet tabs, the inline key figures (running, blocked, awaiting approval, failed, for the run or all work), the run picker and icon actions (search, lists, text view, help; labels appear from 1536px up). Row 2 holds the facet context line (status, scope, highlight selector, alerts) and the selection chips; it collapses when empty. The HUD height is measured, so the canvas, the sheets and the camera stay clear of it. Bottom: the legend as a closed popover beside the one line event ticker ("Latest events"), and the minimap and zoom controls on the right.
- Slide-overs. Details slide in from the right (the inspector: task, agent or deliverable, with the facet's detail first: the run (start control, live AI run panel with cancel, earlier runs), missions, mission log, events and results on Execution; origin, content and versions on Deliverables). Lists slide in from the left (Process: run details, i.e. agents across the process, validation, events, template; Dependencies: waves and blockers; Execution: the execution queue with agent filter; Deliverables: the index with search and status filter). Both are closed by default; the inspector opens on a new selection. Esc closes the lists first, then the inspector (the selection stays), then clears the selection, then the run.
- Camera rule. The camera works in the free area: the room minus the HUD, the bottom bar and any open sheet. With a selection, the selection is centred in that area, so opening the inspector moves the scene instead of hiding the selected node. Without a selection, the scene gets a readable fit (zoom floor 0.85, starting at the left edge). Transitions ease over 420ms; under reduced motion they are instant.
- Dependency graph. A Sugiyama-style layered layout, written in `utils/layered.ts` with no dependency. When no run is selected, tasks are clustered by run in framed areas, ordered by most unfinished work. More than 12 unlinked tasks in a group fold into one summary node ("142 unlinked tasks: 124 completed, ...") that expands on request. Edges are orthogonal with rounded corners, leave and enter through ports spread along the node side, and end in arrowheads. Hover or focus lights the upstream and downstream paths and dims the rest. A Highlight selector shows the critical path (the longest chain of unfinished tasks) or the blocker chains (each blocked task and everything it holds back).
- Process map. Stages sit in step columns ("Step N, K in parallel", with a bracket for parallel stages). A gate without tasks is a diamond with a shield whose icon gives the decision (approved, waiting, rejected). Stage cards carry a progress bar with a done/total count, task rows, agent initials and a task count pill. The current stage glows. Hand-off edges are orthogonal; only live hand-offs animate.
- Nodes. Compact 216x56 cards with a state rail, a status icon, a mono key line, a title of at most 27 characters (the full title appears in a tooltip on focus or hover), agent initials and a count or wave pill. Below 50% zoom, nodes become plain colored shapes and run areas become large labels (`data-lod="far"`).
- Follows the app theme. The room has a dark palette and a light one with the same roles: each state keeps its color family, its word, its icon and its line pattern in both, so a state reads the same whatever the theme. The room re-binds the app tokens (`--surface`, `--text`, `--border`...) to its own palette, so shared components inside its panels follow; overlays use `--cr-ink` (white on dark, navy on light) instead of a fixed white.
- Tokens (`.cr-room` in `src/styles/index.css`, then `[data-theme='light'] .cr-room` and the same for the system light preference): 8px grid. Inter is the UI face, with a heavier display style for the title, and JetBrains Mono is the mono face for keys and counts. Dark palette: room `#060a12` with a 32px plotting grid, node `#0e1628`, raised node `#16223a`, glass overlays (`#0c1424` at 80%) with blur and a 1px hairline; accent (signal blue `#6aa8ff`, also "running"), done `#43c98d`, needs a person `#e8b54a`, blocked `#f39a52`, failed `#ff7a7a`, not started slate `#6b7b96`. Light palette: room `#f3f5f9`, node `#ffffff`, raised node `#eaf0f8`, white glass overlays; accent `#1d5fd0`, done `#0f7346`, needs a person `#855600`, blocked `#ad4a08`, failed `#be2d29`, not started `#5d6981`. `--cr-on-tone` is the text on a filled state color, `--cr-select` the selection fill, `--cr-log` the background of mission logs. Text and state colors pass WCAG AA on every layer of both palettes.
- Status never relies on color alone: each state has an icon (the task status icons), a word in the node label and the legend, and a line style: dashed for not started, a double ring for needs a person, hatching for blocked, a pulse for running.
- Motion: pan and zoom ease (none while dragging or wheeling), sheets slide in with a spring easing, running work pulses, live edges flow. All of it stops under `prefers-reduced-motion` (CSS media query, and the `cr-reduced-motion` class set from `matchMedia` on the room). While loading, a skeleton of ghost nodes is shown, with no layout shift.

### Layout algorithm

`layeredLayout`, memoized per graph and grouping:

1. Cycle breaking: an iterative depth-first search reverses back edges. Cycles are still reported to the user.
2. Layering: longest path from the sources (Kahn order), so every edge points left to right.
3. Long edges are split into dummy nodes, one per crossed layer.
4. Crossing reduction: alternating down and up barycenter sweeps, keeping the order with the fewest counted crossings (16 sweeps, or 6 without counting above 300 nodes).
5. Vertical coordinates: per layer, the nodes stay in order with minimum gaps while getting as close as possible to the mean of their neighbours. This is a weighted isotonic regression, solved exactly with pool adjacent violators. Dummy nodes weigh more, so long edges straighten. A final pass snaps one-to-one links level when there is room, so chains read as straight lines.
6. Routing: ports are sorted by the other end of each edge. Points pass through the dummies and are drawn as orthogonal paths with rounded corners.

Limits:

- A gate stage that has its own tasks (the Startup run) stays a card with a shield badge; only gates without tasks become diamonds.
- The folded cluster lists counts only; expanding it lays out every task in a 4 column grid.
- Zoom and pan are not kept in the URL.
- Crossing counting is quadratic per layer pair and is switched off above 300 nodes.
- Robustness: every step is iterative (no recursion and no spread of large arrays into `Math.max`), so deep or dense graphs cannot overflow the stack. Duplicate edges are dropped. Above 4000 edges (`MAX_EDGES`) or 20000 dummy nodes (`MAX_DUMMIES`) the layout degrades: long edges get no dummy chain and are drawn directly, one crossing sweep runs and crossings are not counted. The canvas then shows a "Simplified layout" notice suggesting focus mode. Crossing counting is also skipped above 4000 segments in one layer gap. Edge routes are keyed by their ends, so ids containing `>` route correctly, and dummy ids never collide with real ids.

### Canvas interaction

- Mouse and trackpad: drag the background to pan, wheel or two finger scroll to pan, Ctrl or pinch to zoom around the pointer, click the minimap to move there.
- Keyboard: the canvas is a focusable region ("canvas"); arrows pan, `+` and `-` zoom, `0` fits the whole scene. The first view keeps labels readable (at least 85%) and starts at the left of a wide scene. Tab reaches every task of a process map; in a graph one node is in the Tab order (roving tabindex), arrows follow links (Left to a dependency, Right to a dependent, Up and Down in a layer), Enter or Space selects, `F` focuses the graph on the node. A focused node is panned into view. Arrows a node handles are not used for panning.
- Page keys: `1` to `4` switch facet, `/` search, `L` lists, `T` text view, Esc as above. Ignored while typing, with a modifier, or while a dialog or menu is open.
- Text alternative: "Text view" (or `T`) replaces the canvas with the same content as lists (stages in order with their tasks, or the dependency graph as nested lists), with the same selection behavior.

### Performance

Layouts (`layoutProcess`, `layoutTaskGraph`) are memoized per run or graph. The scene is drawn once inside one SVG group; pan and zoom only change that group's CSS transform, so moving the view never re-renders nodes. Graph nodes are memoized components: hovering a node re-renders only the nodes whose highlight changes. The minimap draws plain rectangles from the same layout. A 500 node graph renders and pans in the test suite (`tests/control-room.test.tsx`); the runtime caps graphs at 500 nodes and the card says so, with focus mode for a neighbourhood.

### Components

| Component | File | Role |
| --- | --- | --- |
| `ControlCenterPage`, `useControlKeys`, `escapeSelection` | `src/pages/ControlCenterPage.tsx` | Room layout, HUD, keys, Esc chain |
| `Viewport`, `useReveal` | `room/Viewport.tsx` | Pan and zoom surface, zoom controls, minimap |
| `ProcessScene`, `layoutProcess`, `processMini`, `SceneDefs` | `ProcessCanvas.tsx` | Process map renderer (SVG), three modes |
| `GraphScene`, `layoutTaskGraph`, `graphMini` | `room/GraphScene.tsx` | Task graph renderer (SVG), three modes |
| `RoomContext`, `SlideOver`, `CanvasNotice`, `Hud`, `ProcessText`, `GraphText`, `TextSurface`, `useReducedMotion` | `room/RoomUi.tsx` | Sheets, notices, text view |
| `KpiChips` | `room/Kpis.tsx` | Key figures |
| `Legend` | `room/Legend.tsx` | States and line styles |
| `tone.ts` | `room/tone.ts` | State colors and patterns |
| `FacetTrack` | `FacetTrack.tsx` | Facet switcher (segmented HUD) |
| `RunPicker`, `ControlSearch`, `SelectionThread`, `FacetJumps` | | Run scope, search, selection chips, jumps |
| `LatestEvents` | `LatestEvents.tsx` | Event ticker with popover |
| `HelpMenu` | `StatusLegend.tsx` | Purpose and shortcuts |
| `Inspector` | `Inspector.tsx` | Right slide-over, facet detail first |
| `ProcessFacet`, `RunCanvas`, `useRunScene`, `FacetCard` | `facets/ProcessFacet.tsx` | Process canvas, run status card, run details sheet |
| `DependenciesFacet`, `GraphCanvas`, `scopeGraph` | `facets/DependenciesFacet.tsx` | Graph canvas, scope controls, waves and blockers sheet |
| `ExecutionFacet`, `ExecutionDetail`, `useAllTasksGraph` | `facets/ExecutionFacet.tsx` | Live canvas, queue sheet, task execution detail |
| `DeliverablesFacet`, `DeliverableDetail` | `facets/DeliverablesFacet.tsx` | Deliverables canvas, index sheet, deliverable detail |
| `flow.ts`, `trace.ts`, `LogView`, `TaskInsight`, `useAdapterQuery`, `QueryView`, `GapNotice` | | Data logic and states |
| `AgentMatrix`, `DefinitionPanel`, `ValidationList`, `RunEvents`, `RunTasks`, `runEvents` | `src/components/workflows/RunPanels.tsx` | Run sections shared with the Workflow run page |

### URL

Unchanged: `/control?facet=process|dependencies|execution|deliverables` plus the shared selection `?run=&task=&agent=&mission=&deliverable=` (ids validated by `validTraceId`, invalid ones ignored), and for Dependencies `?focus=&depth=&scope=`. `traceHref`, `runHref`, `useControlNav` build every link. View state (pan, zoom, open sheets, text view) is not in the URL.

URL values are looked up only through `Map` or own-property checks (`Object.hasOwn`), never plain object indexing, so `?facet=constructor`, `__proto__`, `toString` or any unknown name falls back to the Process facet. Every id placed in a link path or query is passed through `encodeURIComponent`.

### Error boundaries

`src/components/shared/ErrorBoundary.tsx` wraps the Control center route and the routed page outlet in `AppShell`. A render error shows an in-page panel ("... could not be displayed", the message and a "Try again" button) while the header and navigation keep working. The boundary resets when the URL changes.

### Honest states

Loading, errors and "Not available from this runtime yet" are cards over the canvas, never invented data. The process template, mission logs, the deliverables index, deliverable history and content are read from the runtime (docs/frontend-api-contract.md, "Control center read models"). A runtime that predates these endpoints answers 404 "Unknown endpoint.": the HTTP adapter turns that into a `BackendGapError`, and the run status card, the inspector and the Deliverables card show the gap (with the task deliverables the runtime does report) instead of data. A missing record (404 with another message), a refused content type (415) or a bad payload is an error, never a gap. Invalid ids are refused in the adapter before any request. Logs and deliverable content are text nodes and `<pre>`, never HTML.

### Not done yet

No touch pinch gesture beyond what the browser maps to Ctrl plus wheel. Agent filter in the Execution queue does not dim the canvas. The Process lists sheet does not repeat the stage timeline (it is on the run page, linked). Deliverables are not in the search.

### Control center endpoints

Served by the runtime: `GET /workflows/{workflowId}/definition`, `GET /missions` (index, not used by the UI), `GET /missions/{id}/log?cursor=&limit=`, `GET /deliverables?limit=&cursor=`, `GET /deliverables/{id}`, `GET /deliverables/{id}/versions/{n}/content` and `GET /deliverables/{id}/versions/{n}/exports/{name}` (a file, fetched as a Blob and saved by the browser through an object URL, never shown in the page; `ExportDownloads` under each deliverable text). `ExportDownloads` also offers Generate PDF and Generate HTML (`POST /deliverables/{id}/versions/{n}/export`, intent `deliverable-export`) to a signed-in person when `capabilities.deliverableExport` is true; a version that is not approved is generated as a working draft, and the new file is saved at once. When `capabilities.deliverableApproval` is true, a version that is not approved also gets Approve version N with an optional note (`prepareDeliverableApproval`, which checks the binding against the version's sha256 and the note before the passkey prompt, then `confirmDeliverableApproval`). The Security page shows how long the last isolation self-test stays valid (7 days; warning a day before, alert once expired or never run) and, when `capabilities.securitySelfTest` is true for a signed-in person, a Run the isolation self-test button (`runSecuritySelfTest`, then the report reloads). Shapes are in `src/types/control.ts` and the contract; mappers in `src/services/api/mappers.ts` copy allowlisted fields only, accept `text/plain` and `text/markdown` content only, and pass display text through `visibleText`. The demo adapter serves demonstration values with the same shapes. `GET /missions` has no `status` or `agent` filter, the deliverables of `GET /tasks/{id}` carry no `missionId` or `stageKey`, and a deliverable version's summary and size are null.

## Pagination

Tasks, Workflows, Approvals history and Activity load 50 items per page through cursor pagination (`src/hooks/usePaged.ts`). Each list ends with "Showing N of M" (an `aria-live` status), a keyboard reachable "Load more (K left)" button and "Load all" (stops at 2000 loaded items). Search and client-side filters only cover the loaded items: when more exist, a note says "Searching the N loaded ... of M, not all of them" with a button to load the rest. Tasks and approvals filter by status on the server. If the server reports `truncated: true`, the list says that some items cannot be reached. Home, the header bell, the sidebar badge and the Approvals "Pending" section use `GET /attention`, which is complete, never a page of `/approvals`. The `list*` adapter methods return the first page (up to 500) and serve context lookups only (dashboards, drawers, command palette). Demo mode pages over the demo data plus generated archive records (older than two days, finished), with the same sort orders and envelope.

Components never build requests: pages read data through `useResource(selectors.x)`, which calls the adapter.

## Interface language

The interface is in English or French. The choice is in the session menu (top right), under the theme: Automatic, English or Français; it is kept in the browser (`localStorage` key `kelvyron.language`). Automatic follows the project language (`"language": "fr"` in the config, served by `GET /runtime/status` as `language`), else the browser language, else English.

- What is translated: every text of the interface itself (navigation, pages, buttons, labels, empty states, help texts, messages built by the page), and dates and numbers follow the language.
- Texts written by the runtime (built-in workflow steps, reasons, summaries, security checks, error messages) are kept in English by the runtime for the audit log and the CLI, and translated by the interface when they are exactly a known text or a known sentence shape (`src/i18n/runtime.ts`, `src/i18n/runtime-fr.ts`). `tests/runtime-text-coverage.test.ts` reads the runtime sources and fails when a displayed runtime text has no French, unless it is listed as not shown. Text written by a person or a model (titles, objectives, deliverables) is never changed.
- Errors written by the page itself (`src/services`) are thrown in English and translated where they are shown, by `describeError` or `errorLine` (`src/services/api/errors.ts`), so they follow a language chosen afterwards. Their French is in `src/i18n/fr/errors.ts`; messages with a variable part are sentence shapes of `src/i18n/errors.ts`. `tests/error-texts.test.tsx` reads the sources and fails when a thrown message has no French. An error of the browser or of a provider is shown as written.
- An objective sent from the web UI carries the interface language (`language` on `POST /objectives`): when the project has no `"language"`, the agents and AI calls of that run write in it (docs/startup-mode.md, "Language"). Ids and commands stay as written.
- How it works (`src/i18n/index.tsx`): the English text is the key. `tr('Approvals')` returns it, or its French entry from `src/i18n/fr/*.ts`; `trn(n, one, other)` picks the plural; `N_('...')` marks an English text kept in a constant, translated where it is shown. A text without a French entry shows in English. `tests/i18n-coverage.test.ts` reads every `tr()`, `trn()` and `N_()` text of `src/` and fails when one has no French entry, when the placeholders differ, or when a French text contains an em dash. Changing the language renders the interface again.

## Design

A calm, precise operations console. Graphite surfaces, one indigo accent, semantic color used only in small pills, dots and rails.

Tokens are CSS variables in `src/styles/index.css`, exposed to Tailwind through `@theme inline` (`bg-surface`, `text-muted`, `border-border`, `bg-success/12` ...). Both themes share the same token names; `data-theme` on `<html>` selects the values.

| Token | Dark | Light | Use |
|---|---|---|---|
| bg | #0B0C0E | #F7F7F8 | app background, sidebar |
| surface | #111215 | #FFFFFF | cards, drawer, popovers |
| surface-2 / surface-3 | #16181C / #1D1F24 | #F3F3F5 / #E9EAED | inputs, hover, selected nav |
| border / border-strong | white 7% / 12% | ink 8% / 15% | hairlines |
| text / muted / faint | #ECEDEF / #A3A6AD / #878B94 | #15171B / #565A63 / #60646D | text hierarchy (faint still AA on every surface) |
| accent / accent-strong | #8B8FFB / #5E63E6 | #4A50D8 | focus, selection, links, primary buttons, running |
| success / warning / danger / info | #4FBF87 / #E0A650 / #EE6B67 / #84A6D6 | #126B41 / #864D00 / #AD2A27 / #3A649E | status pills and rails |

Theme: System, Light or Dark from the session menu in the header. Default follows `prefers-color-scheme`; an explicit choice is persisted in `localStorage`. `public/theme-init.js` is loaded synchronously in `<head>` before the stylesheet (an external file, so the CSP keeps `script-src 'self'`) and sets `data-theme` and `color-scheme` on `<html>` before first paint; `src/app/theme.tsx` applies the same rule afterwards. Without JavaScript the CSS falls back to `prefers-color-scheme`.

Contrast: every text and background pair (text, muted, faint and accent on each surface, status pills on their tints, banner label, button text) meets WCAG AA in both themes, checked with plain WCAG luminance math against the token values.

Type: Inter Variable (latin and latin-ext subsets only, declared in `src/styles/fonts.css`) for UI (13.5px base, 13px tables and controls, 12px meta, page titles 22px semibold with tight tracking, metrics 28px), JetBrains Mono Variable for ids, paths, commands, actions and targets. Metrics, timestamps and numeric columns use tabular figures.

Spacing: 4px grid; cards use 16px padding, sections are 20px apart, table rows are 36 to 48px with right aligned numbers. Radius 10px for cards, 6px for controls, full for status pills.

Components:
- Sidebar grouped as Pilot, Manage, Govern, System, with a 2px accent bar on the active item and the pending approval count.
- Header: breadcrumbs, a search trigger (Cmd/Ctrl+K) that opens the command palette, runtime health (labelled "Demo runtime" in demo mode, never "online"), notifications, session menu with the theme switch.
- Workspaces (multi-project, `src/app/workspace.ts`): each project of the runtime has its own address, `/p/<project id>/`, and every page under it reads and acts on that project only (the id is sent on every request as `X-Kelvyron-Project`, and as `?project=` on the event stream). The prefix is the router's basename, so links inside a project stay in it, and two tabs can show two projects. `/` lists every project (`src/pages/WorkspacesPage.tsx`): its folder, objective, status, last activity and how much waits for a person there, most to do first, each a plain link to its address (it opens in a new tab as usual); `/login` is the sign-in page outside any project, and `/server/audit` ("Server log", linked from the list's header once signed in) is the server's own audit log: sign-ins, sign-outs and sessions made outside any project, chained, signed and checked like a project log. In a project, the header breadcrumb names it (KELVYRON, the project, the page): KELVYRON leads to the list, the project is a menu of links to the other projects at the same section, with "All projects" (`src/components/layout/ProjectSwitcher.tsx`). There is no Projects page inside a project: its old address (`/p/<id>/projects`) opens the list, or the project named by `?id=`; a record of another project (a task, a workflow run) links to that project's address, and the command palette lists the other projects (`src/components/shared/ProjectRef.tsx`). Leaving a project loads the page again, so nothing of the previous one stays shown. A project hidden with `kelvyron projects forget` is no longer listed nor opened (`kelvyron projects remember` brings it back). The last project opened is remembered in this browser (`kelvyron.project`, the id only): an address without a project (a bookmark from before workspaces) opens in it, else in the project the server serves, else the only one, else the list. A project the runtime no longer knows sends back to the list, which says so. The list stays live: the page's event stream also asks to be told when another project changes (`projects=all`, the project's id only), and only the list is read again. In a project, the switcher shows what waits in the other projects (`+N` on the button, "N waiting" per project in the menu), and with desktop notifications on (Settings) a project where more starts waiting is announced, once per project, as the list page does for every project. Not in demo mode, which shows every project at once at the usual addresses.
- Command palette: jumps to any page, and to workflow runs, tasks, approvals, projects and agents present in the loaded data. Arrow keys, Enter, Escape.
- Metric strip: number first, label, and a sub line with real derived context (blocked, destructive), no decorative charts.
- Tables: dense rows, sticky header, hover, sortable headers, right aligned numbers, row click opens the detail drawer. Below the md breakpoint the same column definitions render as stacked cards (first column primary, status top right, other columns as labelled fields) with a Sort by control; selection and row opening work the same.
- Detail drawer: a modal dialog (`aria-modal`, labelled by its title) rendered in a portal; the rest of the app is inert while it is open, Tab and Shift+Tab cycle inside it, Escape or backdrop closes it, focus returns to the opener. The command palette uses the same modal behavior.
- Status pills: icon plus text on a tinted background. UNKNOWN has no fill and a dashed outline, so it never reads as secure.
- Approval cards: risk class tag with its own icon (Destructive and External are outlined and louder, with a colored rail), then Action, Target and Scope in monospace.
- Stage graph: at lg and up, a compact stepper (ordered list, `aria-current="step"` on the current stage, parallel stages stacked in one column with fork and join lines) with an "N of M stages" summary; below lg, a segmented progress bar with "Stage 4 of 6: Implement". Below it a vertical timeline, one row per stage: state text, duration or relative time, agents, tasks (status shown only when it differs from the stage), non trivial dependencies only, and gates as an inline row linking a pending gate to its approval. A decision step says who decides it, or decided it, here and in the agents table (`agentGateKeys` in `src/utils/objective.ts`). Completed stages start collapsed; the current stage is tinted. State rule (`stageState.ts`): BLOCKED, DRAFT or READY stages are Waiting (neutral) unless a predecessor failed (directly or upstream) or a run blocker names their gate; a gate in REVIEW is Blocked (amber); FAILED is red; unrecognized status is Unknown (dashed), never green.
- Loading uses skeletons, errors explain the cause and offer a retry, empty states say what will appear.
- Demo banner: a thin striped bar with an explicit "Demonstration data" label, always visible above the app; on phones it shows a shorter explanation that wraps instead of being cut.
- Logo: the KELVYRON brand files in `public/`. The sidebar and the header of the pages outside any project show the horizontal logo, the light version (navy wordmark) on the light theme and the dark version (white wordmark) on the dark theme, cut just above its tagline, with the tagline written as text under the wordmark (the artwork's own is about 3 px at that size; `BrandLogo.tsx`, `index.css` "Brand"); the collapsed control room rail and the phone header show the standalone symbol. Favicons: `favicon.svg` plus PNG sizes, `favicon-180.png` as the Apple touch icon. Product name in the UI: KELVYRON; the command line tool keeps its name (`kelvyron`).

Motion is limited to 150 to 200ms transitions (drawer, popovers, palette) and is disabled under `prefers-reduced-motion`. Every focusable element has a visible accent focus ring.

## Behavior without a backend

In live mode with no server, every section shows "Runtime API unavailable" with a retry button. No value is invented. Approval decision controls are disabled with an explanation and the equivalent CLI command.

## Security notes

- No credentials in source or browser storage (the stored values are the theme preference, key `kelvyron.theme`, the time of the last visit to Home, key `kelvyron.brief.lastVisit`, whether desktop notifications are on, key `kelvyron.notifications`, and the last project opened, key `kelvyron.project`, its id only); same-origin cookie session expected, never an Authorization header.
- Approval decisions are sent only if the runtime advertises `capabilities.approvalDecisions` and a human session exists; provider changes only with `capabilities.providerConfig`. Each needs a passkey assertion over a binding the page recomputes and shows first; the UI shows only the state returned by the server.
- The CSRF token of the session is kept in memory only; write requests carry it with `X-Kelvyron-Intent`. A provider key typed in the page is sent once, in the confirmation request, and is never stored by the page or shown back.
- Security status is PASS only when every capability was verified PASS; any FAIL gives FAIL; anything else stays UNKNOWN.
- Backend and agent text is rendered as React text, never as HTML. A restrictive Content Security Policy is set in `index.html`.
- Runtime text shown to people (task titles and reasons, approval action, target, scope and context, workflow names and blockers, activity messages, graph titles, and the ids inside suggested terminal commands) goes through `visibleText` (`src/utils/visible.ts`). Controls, bidirectional overrides and isolates, zero width and other format characters and blank fillers are replaced by a visible `\u{XXXX}` marker, mirroring the backend terminal filter. Tab and newline are kept. Ids used for API calls and links are not changed.
- Render errors are caught by an in-page error boundary around each page (AppShell) and around the Control center route. The boundary resets when the URL changes.

## Known limitations

- The Settings page holds desktop notifications (a browser preference: a notification for each new item waiting for a person while the interface is open) and the project settings (`ProjectSettingsEditor`, `GET /settings`): operating mode, language, retries after a failed task, task timeout, the organization, accent color, language and evidence levels of exported documents, and which agent roles are on. A change is reviewed value by value, checked in the page (the binding names exactly the change and the passkey challenge is its digest) and confirmed with a passkey, as on the Providers page. Provider settings are edited on the Providers page; execution policies, security settings and the interaction model stay in a terminal by design (they lower or define protections, or run commands).
- A running agent cannot be interrupted or sent a message while it runs. When it needs a decision it stops and asks; the question is answered on its task ("Agent question" above), and the answer resumes its session in a new mission.
- Usage covers the project shown; the **Projects** choice on the Usage page ("All projects") and the **Usage** link of the list of projects (`/usage`, outside any project) add up every project the server knows, one group and one budget per project.
- The demo data module is included in the live bundle (it is not loaded unless demo mode is set).
