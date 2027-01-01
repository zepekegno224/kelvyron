# CLI reference

Generated from `runtime/cli/commands` by `npm run docs:cli`. Do not edit by hand.

Global options: `--json` (machine-readable output), `--cwd DIR` (workspace), `--help`. `kelvyron help`, `kelvyron version`.

Exit codes: 0 OK, 1 error, 2 usage, 3 validation, 4 unauthorized, 5 not found, 6 conflict, 7 provider, 8 locked, 9 integrity.

## Project

### kelvyron init

Initialize KELVYRON state in the current workspace (never modifies existing files)

- Usage: `kelvyron init [--mode generic|project|startup|custom] [--name NAME] [--objective TEXT]`
- Security class: LOCAL_WRITE

### kelvyron discover

Read-only discovery: classify the workspace, detect stack, verify capabilities

- Usage: `kelvyron discover [--no-probe] [--json]`
- Security class: READ_ONLY

### kelvyron inspect

Show the persisted project profile (runs discovery if none exists)

- Usage: `kelvyron inspect [--json]`
- Security class: READ_ONLY

### kelvyron status

Current mode, workflow, tasks, blocked items, approvals and next actions

- Usage: `kelvyron status [--json]`
- Security class: READ_ONLY

### kelvyron mode set

Switch operating mode (generic, project, startup, custom)

- Usage: `kelvyron mode set MODE`
- Security class: LOCAL_WRITE

### kelvyron config

Show effective configuration (sources, warnings) or one key

- Usage: `kelvyron config [KEY]`
- Security class: READ_ONLY

### kelvyron storage status

Show the state storage backend and its collections

- Usage: `kelvyron storage status`
- Security class: READ_ONLY

### kelvyron storage migrate

Copy all state to another backend (file or sqlite) and switch to it; old data is moved to a backup, never deleted

- Usage: `kelvyron storage migrate --to sqlite|file`
- Security class: LOCAL_WRITE

### kelvyron config set

Set a project configuration key (JSON value); security keys are refused

- Usage: `kelvyron config set KEY VALUE`
- Security class: LOCAL_WRITE

### kelvyron config trust

Trust the current project config.json, including commands it defines (human, interactive terminal only)

- Usage: `kelvyron config trust`
- Security class: SENSITIVE
- Executable settings in the workspace config (quality gate commands, agent CLI commands) run outside the agent sandbox. When the file changes outside KELVYRON, they are ignored until a human reviews the file and runs this command.

### kelvyron doctor

Check runtime health (node, state integrity, audit chain, providers, git) and run the isolation self-test

- Usage: `kelvyron doctor [--quick] [--json]`
- Security class: READ_ONLY
- The isolation self-test starts the real agent sandbox and checks the six isolation capabilities (sandbox, filesystem isolation, egress proxy, environment allowlist, workspace manifest, approval broker); it takes a few seconds. Its result is recorded, keyed with the audit signing key, in the KELVYRON home (security/self-test.json) and in the audit log; the security report of the web UI reads it for 7 days. --quick skips the self-test and records nothing.

### kelvyron projects list

List the projects registered on this machine, as the web UI shows them

- Usage: `kelvyron projects list`
- Security class: READ_ONLY

### kelvyron projects forget

Stop showing a project in the web UI and running its autopilot in the server (nothing is deleted)

- Usage: `kelvyron projects forget [PROJECT_ID]`
- Security class: LOCAL_WRITE
- Without an id, the project of the current folder. The server no longer lists or opens it, and retires its autopilot within a minute (a chain already running finishes). Its folder, state, approvals and audit are kept, and the CLI still works in it. A server started in that folder still serves it. Undo: kelvyron projects remember PROJECT_ID.

### kelvyron projects remember

Show a forgotten project in the web UI again

- Usage: `kelvyron projects remember [PROJECT_ID]`
- Security class: LOCAL_WRITE

## Work

### kelvyron plan

Create a workflow run and task plan for an objective

- Usage: `kelvyron plan "objective" [--workflow ID] [--language en|fr] [--no-autopilot] [--agents-decide]`
- Security class: LOCAL_WRITE
- New runs advance by themselves (autopilot, on by default: autopilot.enabledByDefault) while "kelvyron serve" or "kelvyron autopilot watch" runs. They stop at every approval, review and failure, and pause at the run budget (autopilot.budgetUsd). --no-autopilot leaves the run to be started by hand. Warns first when the project folder does not have the latest version of its git remote (git.checkRemote, docs/objective-delivery.md), or when the login of an agent CLI ends within two hours. --agents-decide grants the agents an autonomy mandate for this objective (approver passphrase, interactive terminal): a critic reviews the plan and the tasks, the author revises them, and you are asked only when they do not agree. With the separate approver identity the approval daemon verifies the passphrase, signs the mandate and signs every grant derived from it. --language en|fr sets the language the agents write in for this run (the project language, when set, wins); without it an objective written in French makes the run French.

### kelvyron objective revise

Send the plan and its tasks, or the delivered work, back with a comment (instead of rejecting them)

- Usage: `kelvyron objective revise RUN_ID --text "what to change" [--tasks KEY,KEY]`
- Security class: LOCAL_WRITE
- While the plan and its tasks wait for your decision: the pending request is withdrawn; the author (project-manager) revises the plan and the task list with your comment, then you decide again (or the agents deliberate, under a mandate). While the delivered work waits for your acceptance: the agents redo the tasks named with --tasks (every delivered task without it) with your comment and their previous result, then the work is accepted again (by the agents, under a mandate). At most 5 times per objective. Not from inside an agent session.

### kelvyron run

Execute a task, or all ready tasks of a workflow run (guarded per operation)

- Usage: `kelvyron run TASK_ID | kelvyron run --workflow RUN_ID [--max N]`
- Security class: SENSITIVE
- Each operation inside a task is classified and checked by the Execution Guard. Tasks needing approval are BLOCKED with a pending approval request.

### kelvyron recover

Detect interrupted executions and restore a safe state

- Usage: `kelvyron recover`
- Security class: LOCAL_WRITE

### kelvyron checkpoint

Create, list or restore state checkpoints

- Usage: `kelvyron checkpoint [create LABEL | list | restore ID]`
- Security class: LOCAL_WRITE

### kelvyron delegate

Delegate a task into subtasks (from a JSON file or AI decomposition)

- Usage: `kelvyron delegate TASK_ID (--file subtasks.json | --ai)`
- Security class: LOCAL_WRITE

### kelvyron delegation status

Aggregate and evaluate a delegation

- Usage: `kelvyron delegation status DELEGATION_ID`
- Security class: READ_ONLY

### kelvyron mission list

List agent missions

- Usage: `kelvyron mission list`
- Security class: READ_ONLY

### kelvyron mission show

Show a mission with its provider selection, live progress, error class and recent events

- Usage: `kelvyron mission show MISSION_ID [--events N]`
- Security class: READ_ONLY

### kelvyron mission continue

Continue a finished mission's agent session with a follow-up message (needs agent.execute approval for the task)

- Usage: `kelvyron mission continue MISSION_ID "message"`
- Security class: SENSITIVE

### kelvyron mission interactive

Open an interactive agent session (Claude Code or Codex) in this terminal for a task, after authorization

- Usage: `kelvyron mission interactive TASK_ID [--provider claude-code|codex]`
- Security class: SENSITIVE

### kelvyron mission cancel

Cancel a running mission

- Usage: `kelvyron mission cancel MISSION_ID`
- Security class: LOCAL_WRITE

### kelvyron attention

What waits for you (approvals, failed tasks, reviews, paused runs, stalled executions) and the retries KELVYRON scheduled

- Usage: `kelvyron attention`
- Security class: READ_ONLY
- Each item says why and gives the command that handles it. Same list as the web Home page and the header bell.

### kelvyron autopilot status

Show which workflow runs advance by themselves, their budget and spend, and why one is paused

- Usage: `kelvyron autopilot status [--all]`
- Security class: READ_ONLY

### kelvyron autopilot on

Let a workflow run advance by itself (stops at approvals, reviews, failures; paused at its budget)

- Usage: `kelvyron autopilot on RUN_ID [--budget USD|none]`
- Security class: SENSITIVE

### kelvyron autopilot off

Pause the autopilot of a workflow run (a running chain stops before its next step)

- Usage: `kelvyron autopilot off RUN_ID`
- Security class: LOCAL_WRITE

### kelvyron autopilot watch

Run the autopilot supervisor in this terminal until Ctrl+C (when "kelvyron serve" is not running)

- Usage: `kelvyron autopilot watch`
- Security class: SENSITIVE

## Reporting

### kelvyron report

Generate a report: project|workflow|task|agent|provider|resource|security|validation|startup

- Usage: `kelvyron report [KIND] [--format md|json] [--out FILE]`
- Security class: READ_ONLY

### kelvyron active

Regenerate ACTIVE.md from canonical state

- Usage: `kelvyron active`
- Security class: LOCAL_WRITE

### kelvyron serve

Serve the local HTTP API and the built web UI (127.0.0.1 only by default)

- Usage: `kelvyron serve [--no-project] [--port N] [--host LOOPBACK_ADDR] [--origin URL[,URL]] [--no-autopilot]`
- Security class: READ_ONLY
- Reads use a bearer token (written to KELVYRON_HOME/api/token, mode 0600, new at each start, never printed) or a signed-in web session. Writes (approval decisions, missions and task runs, objectives and the autopilot of a run, answers to agent questions, provider keys and settings, project settings and agent roles, the export and the approval of a deliverable version, running the isolation self-test) need a human web session signed in with a passkey (or the opt-in TOTP fallback) plus a CSRF token; the bearer token never writes. Each approval decision, each provider or settings change and each deliverable approval (in-process approver mode only; with the separate approver identity a deliverable is approved in a terminal) is confirmed with a passkey, except that in the in-process approver mode a SENSITIVE decision made within the decision window (security.web.decisionWindowMinutes after a passkey sign-in or decision) needs no new prompt. Allowed browser origins default to http://localhost:PORT and http://localhost:5173 (security.web.origins or --origin to change; loopback addresses or names under .localhost, such as http://kelvyron.localhost:7878 with security.web.rpId "kelvyron.localhost", which keeps the cookies of other local apps apart). Only loopback addresses are accepted: there is no remote mode. The web UI shows every project registered on this machine ("kelvyron init" registers one), each at its own address (/p/PROJECT_ID/). Started in a project folder, the server also serves that project by default; with --no-project it has no project of its own (start it from any folder, for example as the user service), and every project is equal. The autopilot of every project runs while the server runs (unless --no-autopilot).

## Governance

### kelvyron audit verify

Verify the hash chain of the audit log

- Usage: `kelvyron audit verify`
- Security class: READ_ONLY

### kelvyron audit acknowledge

Acknowledge a recorded audit integrity violation (human, interactive terminal only)

- Usage: `kelvyron audit acknowledge --reason TEXT`
- Security class: SENSITIVE
- Keeps the incident in the signed audit state and writes it to the log. It does not restore lost entries. When the log no longer chains, it is moved aside (never deleted) and a new segment starts.

### kelvyron audit tail

Show recent audit events

- Usage: `kelvyron audit tail [--limit N] [--type PREFIX]`
- Security class: READ_ONLY

### kelvyron approval list

List approval requests and records

- Usage: `kelvyron approval list [--status PENDING|APPROVED|...]`
- Security class: READ_ONLY

### kelvyron approval request

Request approval for a specific action on a specific target (agents may request)

- Usage: `kelvyron approval request ACTION TARGET [--env ENV] [--reason TEXT] [--task TASK_ID] [--mission MISSION_ID]`
- Security class: LOCAL_WRITE
- An approval meant for an agent mission must name its task (--task, optionally --mission): agents can only use approvals bound to their own task. Approvals without a task are usable by KELVYRON and human commands only.

### kelvyron approval check

Check whether an action on a target currently has a valid approval (does not consume it)

- Usage: `kelvyron approval check ACTION TARGET [--env ENV]`
- Security class: READ_ONLY

### kelvyron approval grant

Grant a pending approval (human, interactive terminal only)

- Usage: `kelvyron approval grant APPROVAL_ID [--expires MINUTES] [--uses N]`
- Security class: SENSITIVE
- Refused inside agent sessions and when input is not an interactive terminal. The approval covers exactly the requested action, target and environment. A mandate for the agents (run.autonomy) is always granted for 7 days, once (--expires and --uses are refused for it); deciding a mandate asked for with an objective starts that objective.

### kelvyron approve

Grant a pending approval through the separate approval daemon (human, interactive terminal only)

- Usage: `kelvyron approve APPROVAL_ID [--expires MINUTES] [--uses N]`
- Security class: SENSITIVE
- Requires security.approver.mode = "daemon" in the global config. The passphrase is verified by the approval daemon (kelvyron-approverd), which signs the grant; KELVYRON only holds its public key. Fails closed when the daemon is unreachable.

### kelvyron approver status

Show the approver mode and whether the approval daemon is reachable and matches the pinned key

- Usage: `kelvyron approver status`
- Security class: READ_ONLY

### kelvyron approval passphrase

Set or change the approver passphrase (human, interactive terminal only)

- Usage: `kelvyron approval passphrase`
- Security class: SENSITIVE
- Every protected decision (grant, reject, revoke, review, config trust) asks for this passphrase on the terminal. Changing it requires the current one. It is stored as a scrypt hash in the KELVYRON home, never in a project.

### kelvyron approval reject

Reject a pending approval (human, interactive terminal only)

- Usage: `kelvyron approval reject APPROVAL_ID [--reason TEXT]`
- Security class: SENSITIVE

### kelvyron approval revoke

Revoke an approval (human, interactive terminal only)

- Usage: `kelvyron approval revoke APPROVAL_ID`
- Security class: SENSITIVE

### kelvyron policy list

List the operations the Execution Guard knows, their class and whether they need a person's approval

- Usage: `kelvyron policy list`
- Security class: READ_ONLY

### kelvyron guard check

Check whether an operation is currently allowed (no side effects)

- Usage: `kelvyron guard check ACTION [TARGET] [--env ENV]`
- Security class: READ_ONLY

## Tasks

### kelvyron task list

List tasks

- Usage: `kelvyron task list [--status S] [--workflow RUN_ID]`
- Security class: READ_ONLY

### kelvyron task show

Show a task with history, validation and result

- Usage: `kelvyron task show TASK_ID`
- Security class: READ_ONLY

### kelvyron task create

Create an ad-hoc task

- Usage: `kelvyron task create --title T --objective O [--type analysis] [--agent ID] [--criteria "a;b"] [--depends ID,ID] [--files a,b]`
- Security class: LOCAL_WRITE

### kelvyron task start

AGENT_FIRST: claim a task for the current agent session and print its mission brief

- Usage: `kelvyron task start TASK_ID`
- Security class: LOCAL_WRITE

### kelvyron task submit

AGENT_FIRST: submit the result of a started task for validation

- Usage: `kelvyron task submit TASK_ID --result FILE|-`
- Security class: LOCAL_WRITE

### kelvyron task review

Human review of a task in REVIEW (trusted terminal only)

- Usage: `kelvyron task review TASK_ID --accept|--send-back|--reject|--exception [--note TEXT]`
- Security class: SENSITIVE
- --send-back --note "what to change" gives the task back to its agent with your comment (at most 5 times); the new result comes back to you. It approves nothing, so no passphrase is asked; refused inside an agent session. --reject ends the attempt as failed. Accepting a result whose mandatory checks failed needs --exception and a reason. The same review is on the page of the task (docs/objective-delivery.md).

### kelvyron task due

Set or clear the due date of a task (ISO 8601)

- Usage: `kelvyron task due TASK_ID DATE|none`
- Security class: LOCAL_WRITE
- DATE is YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS]Z (or with an offset such as +02:00). "none" clears the due date.

### kelvyron task comment

Add a comment (or, from a human terminal, a decision) to a task

- Usage: `kelvyron task comment TASK_ID --text TEXT [--kind comment|decision]`
- Security class: LOCAL_WRITE
- Text is plain text, at most 2000 characters, 200 comments per task; values that look like secrets are redacted before storage. A decision records what was decided; it is not an approval and grants nothing. Decisions cannot be recorded from inside an agent session.

### kelvyron task criterion

Mark one acceptance criterion as met, not met or pending

- Usage: `kelvyron task criterion TASK_ID N --status met|not-met|pending [--note TEXT]`
- Security class: LOCAL_WRITE
- N is the 1-based position shown by "kelvyron task show". The status is informational: it does not change task validation, which stays with "kelvyron task submit" and review.

### kelvyron task answer

Answer the question an agent asked; its session goes on with the answer

- Usage: `kelvyron task answer TASK_ID --text ANSWER [--allow-files]`
- Security class: LOCAL_WRITE
- Only for a task BLOCKED on an agent question (shown by "kelvyron task show" and "kelvyron attention"). The agent resumes its session in a new mission with the answer; the result is validated like any run. That mission needs its own agent.execute approval: without it, the request is created and nothing else changes. An answer alone never changes which files the task may change: when the agent names files it needs, --allow-files adds them to the task. The answer takes precedence over the acceptance criteria it contradicts, and reviewers and the acceptance are told of it. Refused inside an agent session: an agent cannot answer its own question.

### kelvyron task unblock

Re-evaluate a blocked task (after configuring a provider or granting an approval)

- Usage: `kelvyron task unblock TASK_ID`
- Security class: LOCAL_WRITE

### kelvyron task retry

Return a FAILED task to READY within its retry budget

- Usage: `kelvyron task retry TASK_ID`
- Security class: LOCAL_WRITE

### kelvyron task cancel

Cancel a task

- Usage: `kelvyron task cancel TASK_ID`
- Security class: LOCAL_WRITE

### kelvyron task prioritize

Set a human-locked priority score (0-5)

- Usage: `kelvyron task prioritize TASK_ID SCORE`
- Security class: LOCAL_WRITE

## Workflows

### kelvyron workflow list

List available workflow definitions

- Usage: `kelvyron workflow list`
- Security class: READ_ONLY

### kelvyron workflow show

Show a workflow definition

- Usage: `kelvyron workflow show ID`
- Security class: READ_ONLY

### kelvyron workflow runs

List workflow runs and their status

- Usage: `kelvyron workflow runs`
- Security class: READ_ONLY

### kelvyron workflow cancel

Cancel a workflow run

- Usage: `kelvyron workflow cancel RUN_ID`
- Security class: LOCAL_WRITE

## Agents

### kelvyron agent list

List agent roles and lifecycle status

- Usage: `kelvyron agent list`
- Security class: READ_ONLY

### kelvyron agent show

Show an agent contract

- Usage: `kelvyron agent show AGENT_ID`
- Security class: READ_ONLY

### kelvyron agent activate

Activate an agent role

- Usage: `kelvyron agent activate AGENT_ID`
- Security class: LOCAL_WRITE

### kelvyron agent deactivate

Deactivate an agent role

- Usage: `kelvyron agent deactivate AGENT_ID`
- Security class: LOCAL_WRITE

## Git

### kelvyron git status

Read-only git inspection with Git Guard warnings

- Usage: `kelvyron git status`
- Security class: READ_ONLY

### kelvyron git check-commit-msg

Validate a commit message against the commit policy (used by commit-msg hook)

- Usage: `kelvyron git check-commit-msg FILE`
- Security class: READ_ONLY

### kelvyron git check

Git Guard decision for commit|push|merge|rebase|cherry-pick (used by hooks)

- Usage: `kelvyron git check OPERATION [--branch B] [--consume]`
- Security class: READ_ONLY

## Company

### kelvyron research add

Record a research source you verified (title, URL, excerpt)

- Usage: `kelvyron research add --title T (--url U | --reference R) --excerpt E [--retrieved YYYY-MM-DD] [--limitations L]`
- Security class: LOCAL_WRITE

### kelvyron research list

List recorded research sources and research capability

- Usage: `kelvyron research list`
- Security class: READ_ONLY

### kelvyron research search

Search the web with the configured provider (needs approval for the provider host)

- Usage: `kelvyron research search "query" [--limit N]`
- Security class: EXTERNAL

### kelvyron research fetch

Fetch a web page and record it as a source (needs approval for the host)

- Usage: `kelvyron research fetch URL [--query "terms for the excerpt"]`
- Security class: EXTERNAL

### kelvyron knowledge list

List company knowledge entries with status and provenance

- Usage: `kelvyron knowledge list [--status VERIFIED|UNVERIFIED|DEPRECATED]`
- Security class: READ_ONLY

### kelvyron knowledge add

Add a knowledge entry, UNVERIFIED until "kelvyron knowledge verify"

- Usage: `kelvyron knowledge add KIND "statement"`
- Security class: LOCAL_WRITE
- The entry is UNVERIFIED whoever adds it: nothing here proves a person typed it. A person makes it VERIFIED with "kelvyron knowledge verify ID" (interactive terminal, approver passphrase). The source recorded ("human", or "ai" inside an agent session) is a label from environment markers, not a proof.

### kelvyron knowledge verify

Mark a knowledge entry VERIFIED (human, interactive terminal only)

- Usage: `kelvyron knowledge verify ID`
- Security class: SENSITIVE

### kelvyron deliverable list

List versioned deliverables and their evidence levels

- Usage: `kelvyron deliverable list [--all]`
- Security class: READ_ONLY

### kelvyron deliverable approve

Approve a deliverable version for publication (human, interactive terminal only)

- Usage: `kelvyron deliverable approve SLUG [--version N] [--note "text"]`
- Security class: SENSITIVE
- Approves the latest version, or --version N. The content is first checked against the hash recorded when it was saved: a file changed since is refused. Only an APPROVED version is exported without --draft while deliverables.export.requireApproval is true (the default). A new version of the deliverable starts as DRAFT again.

### kelvyron deliverable export

Export a deliverable as a publication PDF or HTML (no internal ids, agents or draft notes)

- Usage: `kelvyron deliverable export SLUG [--version N] [--format pdf|html] [--draft]`
- Security class: LOCAL_WRITE
- Writes <workspace>/exports/SLUG-vN.pdf (or .html): a title page (deliverables.export.organization, logo, accentColor), the content in the project language (deliverables.export.language, else "language"), and the evidence levels in an annex (deliverables.export.evidence: annex, inline or none). The PDF is printed by Chrome or Chromium in headless mode (KELVYRON_CHROME, else found on PATH); without one, the HTML is written instead. A version that is not APPROVED is refused unless --draft, which marks the copy as a working draft. The content must still match the hash recorded when it was saved.

## Providers

### kelvyron provider list

List AI and agent execution providers with configuration status and capabilities

- Usage: `kelvyron provider list`
- Security class: READ_ONLY

### kelvyron provider check

Health-check providers and discover models (network calls only to configured providers)

- Usage: `kelvyron provider check [--json]`
- Security class: READ_ONLY

### kelvyron provider show

Show one agent execution provider: version, authentication and every capability (supported or not)

- Usage: `kelvyron provider show ID`
- Security class: READ_ONLY

### kelvyron ai ask

Send a prompt through the AI Service (selection, guard, redaction, usage tracking)

- Usage: `kelvyron ai ask "prompt" [--provider ID] [--complexity low|medium|high] [--local]`
- Security class: EXTERNAL

### kelvyron usage

Usage and estimated cost per provider, model and task

- Usage: `kelvyron usage`
- Security class: READ_ONLY

## Installation

### kelvyron install

Inspect, preview or apply a non-destructive installation of integrations

- Usage: `kelvyron install [--mode inspect|preview|install|repair|uninstall] [--claude-code] [--codex] [--git-hooks] [--all]`
- Security class: SENSITIVE
- inspect and preview are read-only. install, repair and uninstall require an approval for install.apply / install.uninstall on this workspace; existing files are never overwritten: content is appended in marked blocks or merged, with backups and a rollback manifest.

### kelvyron update

Detect version and preview or apply the migration of a pre-release installation (configVersion "2.0" or the Markdown orchestrator layout) to the current format (explicit approval required to apply)

- Usage: `kelvyron update [--apply] [--rollback BACKUP_ID]`
- Security class: SENSITIVE

## Web UI

### kelvyron web enroll

Print a one-time code to enroll a passkey for the web UI (human, interactive terminal only)

- Usage: `kelvyron web enroll [--ttl MINUTES]`
- Security class: SENSITIVE
- The code (100 bits, single use, 10 minutes by default, at most 60, burned after 5 wrong tries) is typed on the web sign-in page together with the approver passphrase, then the browser creates the passkey (user verification required). A new code replaces any previous one.

### kelvyron web status

Show the web UI authentication state (passkeys, enrollment, TOTP, mode)

- Usage: `kelvyron web status`
- Security class: READ_ONLY

### kelvyron web credentials

List passkeys, revoke one, or seal the passkey store (revoke and seal: human, interactive terminal, approver passphrase)

- Usage: `kelvyron web credentials list | kelvyron web credentials revoke CREDENTIAL_ID | kelvyron web credentials seal`
- Security class: SENSITIVE
- Revoking a passkey also ends every web session. In daemon mode the approval daemon holds the passkeys and checks the passphrase itself. In-process mode: the passkey store is sealed with a key derived from the approver passphrase; "seal" re-seals it after you reviewed the listed passkeys (a store created by an older version, or one that fails its seal check).

### kelvyron web totp

Enable or disable the TOTP sign-in fallback (human, interactive terminal, approver passphrase)

- Usage: `kelvyron web totp enable | kelvyron web totp disable`
- Security class: SENSITIVE
- Opt-in. TOTP sign-in also asks for the approver passphrase. A TOTP session can read and start or message missions, but approval decisions and provider changes still need a passkey confirmation (in the in-process approver mode a SENSITIVE decision within the decision window opened by a passkey needs no new prompt). The secret is shown once on this terminal and kept in KELVYRON_HOME/web (0600).

### kelvyron web sessions

End every web UI session at once

- Usage: `kelvyron web sessions revoke`
- Security class: SENSITIVE
