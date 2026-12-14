# CLI reference

Generated from `runtime/cli/commands` by `npm run docs:cli`. Do not edit by hand.

Global options: `--json` (machine-readable output), `--cwd DIR` (workspace), `--help`. `bootstrap help`, `bootstrap version`.

Exit codes: 0 OK, 1 error, 2 usage, 3 validation, 4 unauthorized, 5 not found, 6 conflict, 7 provider, 8 locked, 9 integrity.

## Project

### bootstrap init

Initialize Bootstrap state in the current workspace (never modifies existing files)

- Usage: `bootstrap init [--mode generic|project|startup|custom] [--name NAME] [--objective TEXT]`
- Security class: LOCAL_WRITE

### bootstrap discover

Read-only discovery: classify the workspace, detect stack, verify capabilities

- Usage: `bootstrap discover [--no-probe] [--json]`
- Security class: READ_ONLY

### bootstrap inspect

Show the persisted project profile (runs discovery if none exists)

- Usage: `bootstrap inspect [--json]`
- Security class: READ_ONLY

### bootstrap status

Current mode, workflow, tasks, blocked items, approvals and next actions

- Usage: `bootstrap status [--json]`
- Security class: READ_ONLY

### bootstrap mode set

Switch operating mode (generic, project, startup, custom)

- Usage: `bootstrap mode set MODE`
- Security class: LOCAL_WRITE

### bootstrap config

Show effective configuration (sources, warnings) or one key

- Usage: `bootstrap config [KEY]`
- Security class: READ_ONLY

### bootstrap storage status

Show the state storage backend and its collections

- Usage: `bootstrap storage status`
- Security class: READ_ONLY

### bootstrap storage migrate

Copy all state to another backend (file or sqlite) and switch to it; old data is moved to a backup, never deleted

- Usage: `bootstrap storage migrate --to sqlite|file`
- Security class: LOCAL_WRITE

### bootstrap config set

Set a project configuration key (JSON value); security keys are refused

- Usage: `bootstrap config set KEY VALUE`
- Security class: LOCAL_WRITE

### bootstrap config trust

Trust the current project config.json, including commands it defines (human, interactive terminal only)

- Usage: `bootstrap config trust`
- Security class: SENSITIVE
- Executable settings in the workspace config (quality gate commands, agent CLI commands) run outside the agent sandbox. When the file changes outside Bootstrap, they are ignored until a human reviews the file and runs this command.

### bootstrap security relocate

Move protected data (state, approvals, audit, missions) out of the workspace (human, interactive terminal only)

- Usage: `bootstrap security relocate [--dry-run]`
- Security class: SENSITIVE
- Required before agent missions can run on a project created with the legacy layout. Copies, verifies, then moves the workspace originals to .bootstrap/backups/relocated-<time>/. Nothing is deleted.

### bootstrap doctor

Check runtime health: node, state integrity, audit chain, providers, git

- Usage: `bootstrap doctor [--json]`
- Security class: READ_ONLY

### bootstrap projects list

List the projects registered on this machine, as the web UI shows them

- Usage: `bootstrap projects list`
- Security class: READ_ONLY

### bootstrap projects forget

Stop showing a project in the web UI and running its autopilot in the server (nothing is deleted)

- Usage: `bootstrap projects forget [PROJECT_ID]`
- Security class: LOCAL_WRITE
- Without an id, the project of the current folder. The server no longer lists or opens it, and retires its autopilot within a minute (a chain already running finishes). Its folder, state, approvals and audit are kept, and the CLI still works in it. A server started in that folder still serves it. Undo: bootstrap projects remember PROJECT_ID.

### bootstrap projects remember

Show a forgotten project in the web UI again

- Usage: `bootstrap projects remember [PROJECT_ID]`
- Security class: LOCAL_WRITE

## Work

### bootstrap plan

Create a workflow run and task plan for an objective

- Usage: `bootstrap plan "objective" [--workflow ID] [--no-autopilot] [--agents-decide]`
- Security class: LOCAL_WRITE
- New runs advance by themselves (autopilot, on by default: autopilot.enabledByDefault) while "bootstrap serve" or "bootstrap autopilot watch" runs. They stop at every approval, review and failure, and pause at the run budget (autopilot.budgetUsd). --no-autopilot leaves the run to be started by hand. --agents-decide grants the agents an autonomy mandate for this objective (approver passphrase, interactive terminal): a critic reviews the plan and the tasks, the author revises them, and you are asked only when they do not agree. With the separate approver identity the approval daemon verifies the passphrase, signs the mandate and signs every grant derived from it.

### bootstrap objective revise

Send the plan and its tasks, or the delivered work, back with a comment (instead of rejecting them)

- Usage: `bootstrap objective revise RUN_ID --text "what to change" [--tasks KEY,KEY]`
- Security class: LOCAL_WRITE
- While the plan and its tasks wait for your decision: the pending request is withdrawn; the author (project-manager) revises the plan and the task list with your comment, then you decide again (or the agents deliberate, under a mandate). While the delivered work waits for your acceptance: the agents redo the tasks named with --tasks (every delivered task without it) with your comment and their previous result, then the work is accepted again (by the agents, under a mandate). At most 5 times per objective. Not from inside an agent session.

### bootstrap run

Execute a task, or all ready tasks of a workflow run (guarded per operation)

- Usage: `bootstrap run TASK_ID | bootstrap run --workflow RUN_ID [--max N]`
- Security class: SENSITIVE
- Each operation inside a task is classified and checked by the Execution Guard. Tasks needing approval are BLOCKED with a pending approval request.

### bootstrap recover

Detect interrupted executions and restore a safe state

- Usage: `bootstrap recover`
- Security class: LOCAL_WRITE

### bootstrap checkpoint

Create, list or restore state checkpoints

- Usage: `bootstrap checkpoint [create LABEL | list | restore ID]`
- Security class: LOCAL_WRITE

### bootstrap delegate

Delegate a task into subtasks (from a JSON file or AI decomposition)

- Usage: `bootstrap delegate TASK_ID (--file subtasks.json | --ai)`
- Security class: LOCAL_WRITE

### bootstrap delegation status

Aggregate and evaluate a delegation

- Usage: `bootstrap delegation status DELEGATION_ID`
- Security class: READ_ONLY

### bootstrap mission list

List agent missions

- Usage: `bootstrap mission list`
- Security class: READ_ONLY

### bootstrap mission show

Show a mission with its provider selection, live progress, error class and recent events

- Usage: `bootstrap mission show MISSION_ID [--events N]`
- Security class: READ_ONLY

### bootstrap mission continue

Continue a finished mission's agent session with a follow-up message (needs agent.execute approval for the task)

- Usage: `bootstrap mission continue MISSION_ID "message"`
- Security class: SENSITIVE

### bootstrap mission interactive

Open an interactive agent session (Claude Code or Codex) in this terminal for a task, after authorization

- Usage: `bootstrap mission interactive TASK_ID [--provider claude-code|codex]`
- Security class: SENSITIVE

### bootstrap mission cancel

Cancel a running mission

- Usage: `bootstrap mission cancel MISSION_ID`
- Security class: LOCAL_WRITE

### bootstrap attention

What waits for you (approvals, failed tasks, reviews, paused runs, stalled executions) and the retries Bootstrap scheduled

- Usage: `bootstrap attention`
- Security class: READ_ONLY
- Each item says why and gives the command that handles it. Same list as the web Home page and the header bell.

### bootstrap autopilot status

Show which workflow runs advance by themselves, their budget and spend, and why one is paused

- Usage: `bootstrap autopilot status [--all]`
- Security class: READ_ONLY

### bootstrap autopilot on

Let a workflow run advance by itself (stops at approvals, reviews, failures; paused at its budget)

- Usage: `bootstrap autopilot on RUN_ID [--budget USD|none]`
- Security class: SENSITIVE

### bootstrap autopilot off

Pause the autopilot of a workflow run (a running chain stops before its next step)

- Usage: `bootstrap autopilot off RUN_ID`
- Security class: LOCAL_WRITE

### bootstrap autopilot watch

Run the autopilot supervisor in this terminal until Ctrl+C (when "bootstrap serve" is not running)

- Usage: `bootstrap autopilot watch`
- Security class: SENSITIVE

## Reporting

### bootstrap report

Generate a report: project|workflow|task|agent|provider|resource|security|validation|startup

- Usage: `bootstrap report [KIND] [--format md|json] [--out FILE]`
- Security class: READ_ONLY

### bootstrap active

Regenerate ACTIVE.md from canonical state

- Usage: `bootstrap active`
- Security class: LOCAL_WRITE

### bootstrap serve

Serve the local HTTP API and the built web UI (127.0.0.1 only by default)

- Usage: `bootstrap serve [--no-project] [--port N] [--host LOOPBACK_ADDR] [--origin URL[,URL]] [--no-autopilot]`
- Security class: READ_ONLY
- Reads use a bearer token (written to BOOTSTRAP_HOME/api/token, mode 0600, new at each start, never printed) or a signed-in web session. Writes (approval decisions, mission start, follow-up, cancel) need a human web session signed in with a passkey (or the opt-in TOTP fallback) plus a CSRF token, and each approval decision needs its own passkey confirmation; the bearer token never writes. Allowed browser origins default to http://localhost:PORT and http://localhost:5173 (security.web.origins or --origin to change). Only loopback addresses are accepted: there is no remote mode. The web UI shows every project registered on this machine ("bootstrap init" registers one), each at its own address (/p/PROJECT_ID/). Started in a project folder, the server also serves that project by default; with --no-project it has no project of its own (start it from any folder, for example as the user service), and every project is equal. The autopilot of every project runs while the server runs (unless --no-autopilot).

## Governance

### bootstrap audit verify

Verify the hash chain of the audit log

- Usage: `bootstrap audit verify`
- Security class: READ_ONLY

### bootstrap audit acknowledge

Acknowledge a recorded audit integrity violation (human, interactive terminal only)

- Usage: `bootstrap audit acknowledge --reason TEXT`
- Security class: SENSITIVE
- Keeps the incident in the signed audit state and writes it to the log. It does not restore lost entries. When the log no longer chains, it is moved aside (never deleted) and a new segment starts.

### bootstrap audit tail

Show recent audit events

- Usage: `bootstrap audit tail [--limit N] [--type PREFIX]`
- Security class: READ_ONLY

### bootstrap approval list

List approval requests and records

- Usage: `bootstrap approval list [--status PENDING|APPROVED|...]`
- Security class: READ_ONLY

### bootstrap approval request

Request approval for a specific action on a specific target (agents may request)

- Usage: `bootstrap approval request ACTION TARGET [--env ENV] [--reason TEXT] [--task TASK_ID] [--mission MISSION_ID]`
- Security class: LOCAL_WRITE
- An approval meant for an agent mission must name its task (--task, optionally --mission): agents can only use approvals bound to their own task. Approvals without a task are usable by Bootstrap and human commands only.

### bootstrap approval check

Check whether an action on a target currently has a valid approval (does not consume it)

- Usage: `bootstrap approval check ACTION TARGET [--env ENV]`
- Security class: READ_ONLY

### bootstrap approval grant

Grant a pending approval (human, interactive terminal only)

- Usage: `bootstrap approval grant APPROVAL_ID [--expires MINUTES] [--uses N]`
- Security class: SENSITIVE
- Refused inside agent sessions and when input is not an interactive terminal. The approval covers exactly the requested action, target and environment. A mandate for the agents (run.autonomy) is always granted for 7 days, once (--expires and --uses are refused for it); deciding a mandate asked for with an objective starts that objective.

### bootstrap approve

Grant a pending approval through the separate approval daemon (human, interactive terminal only)

- Usage: `bootstrap approve APPROVAL_ID [--expires MINUTES] [--uses N]`
- Security class: SENSITIVE
- Requires security.approver.mode = "daemon" in the global config. The passphrase is verified by bootstrap-approverd, which signs the grant; Bootstrap only holds its public key. Fails closed when the daemon is unreachable.

### bootstrap approver status

Show the approver mode and whether the approval daemon is reachable and matches the pinned key

- Usage: `bootstrap approver status`
- Security class: READ_ONLY

### bootstrap approval passphrase

Set or change the approver passphrase (human, interactive terminal only)

- Usage: `bootstrap approval passphrase`
- Security class: SENSITIVE
- Every protected decision (grant, reject, revoke, review, config trust) asks for this passphrase on the terminal. Changing it requires the current one. It is stored as a scrypt hash in the Bootstrap home, never in a project.

### bootstrap approval reject

Reject a pending approval (human, interactive terminal only)

- Usage: `bootstrap approval reject APPROVAL_ID [--reason TEXT]`
- Security class: SENSITIVE

### bootstrap approval revoke

Revoke an approval (human, interactive terminal only)

- Usage: `bootstrap approval revoke APPROVAL_ID`
- Security class: SENSITIVE

### bootstrap policy list

List the operations the Execution Guard knows, their class and whether they need a person's approval

- Usage: `bootstrap policy list`
- Security class: READ_ONLY

### bootstrap guard check

Check whether an operation is currently allowed (no side effects)

- Usage: `bootstrap guard check ACTION [TARGET] [--env ENV]`
- Security class: READ_ONLY

## Tasks

### bootstrap task list

List tasks

- Usage: `bootstrap task list [--status S] [--workflow RUN_ID]`
- Security class: READ_ONLY

### bootstrap task show

Show a task with history, validation and result

- Usage: `bootstrap task show TASK_ID`
- Security class: READ_ONLY

### bootstrap task create

Create an ad-hoc task

- Usage: `bootstrap task create --title T --objective O [--type analysis] [--agent ID] [--criteria "a;b"] [--depends ID,ID] [--files a,b]`
- Security class: LOCAL_WRITE

### bootstrap task start

AGENT_FIRST: claim a task for the current agent session and print its mission brief

- Usage: `bootstrap task start TASK_ID`
- Security class: LOCAL_WRITE

### bootstrap task submit

AGENT_FIRST: submit the result of a started task for validation

- Usage: `bootstrap task submit TASK_ID --result FILE|-`
- Security class: LOCAL_WRITE

### bootstrap task review

Human review of a task in REVIEW (trusted terminal only)

- Usage: `bootstrap task review TASK_ID --accept|--reject|--exception [--note TEXT]`
- Security class: SENSITIVE

### bootstrap task due

Set or clear the due date of a task (ISO 8601)

- Usage: `bootstrap task due TASK_ID DATE|none`
- Security class: LOCAL_WRITE
- DATE is YYYY-MM-DD or YYYY-MM-DDTHH:MM[:SS]Z (or with an offset such as +02:00). "none" clears the due date.

### bootstrap task comment

Add a comment (or, from a human terminal, a decision) to a task

- Usage: `bootstrap task comment TASK_ID --text TEXT [--kind comment|decision]`
- Security class: LOCAL_WRITE
- Text is plain text, at most 2000 characters, 200 comments per task; values that look like secrets are redacted before storage. A decision records what was decided; it is not an approval and grants nothing. Decisions cannot be recorded from inside an agent session.

### bootstrap task criterion

Mark one acceptance criterion as met, not met or pending

- Usage: `bootstrap task criterion TASK_ID N --status met|not-met|pending [--note TEXT]`
- Security class: LOCAL_WRITE
- N is the 1-based position shown by "bootstrap task show". The status is informational: it does not change task validation, which stays with "bootstrap task submit" and review.

### bootstrap task answer

Answer the question an agent asked; its session goes on with the answer

- Usage: `bootstrap task answer TASK_ID --text ANSWER`
- Security class: LOCAL_WRITE
- Only for a task BLOCKED on an agent question (shown by "bootstrap task show" and "bootstrap attention"). The agent resumes its session in a new mission with the answer; the result is validated like any run. That mission needs its own agent.execute approval: without it, the request is created and nothing else changes. Refused inside an agent session: an agent cannot answer its own question.

### bootstrap task unblock

Re-evaluate a blocked task (after configuring a provider or granting an approval)

- Usage: `bootstrap task unblock TASK_ID`
- Security class: LOCAL_WRITE

### bootstrap task retry

Return a FAILED task to READY within its retry budget

- Usage: `bootstrap task retry TASK_ID`
- Security class: LOCAL_WRITE

### bootstrap task cancel

Cancel a task

- Usage: `bootstrap task cancel TASK_ID`
- Security class: LOCAL_WRITE

### bootstrap task prioritize

Set a human-locked priority score (0-5)

- Usage: `bootstrap task prioritize TASK_ID SCORE`
- Security class: LOCAL_WRITE

## Workflows

### bootstrap workflow list

List available workflow definitions

- Usage: `bootstrap workflow list`
- Security class: READ_ONLY

### bootstrap workflow show

Show a workflow definition

- Usage: `bootstrap workflow show ID`
- Security class: READ_ONLY

### bootstrap workflow runs

List workflow runs and their status

- Usage: `bootstrap workflow runs`
- Security class: READ_ONLY

### bootstrap workflow cancel

Cancel a workflow run

- Usage: `bootstrap workflow cancel RUN_ID`
- Security class: LOCAL_WRITE

## Agents

### bootstrap agent list

List agent roles and lifecycle status

- Usage: `bootstrap agent list`
- Security class: READ_ONLY

### bootstrap agent show

Show an agent contract

- Usage: `bootstrap agent show AGENT_ID`
- Security class: READ_ONLY

### bootstrap agent activate

Activate an agent role

- Usage: `bootstrap agent activate AGENT_ID`
- Security class: LOCAL_WRITE

### bootstrap agent deactivate

Deactivate an agent role

- Usage: `bootstrap agent deactivate AGENT_ID`
- Security class: LOCAL_WRITE

## Git

### bootstrap git status

Read-only git inspection with Git Guard warnings

- Usage: `bootstrap git status`
- Security class: READ_ONLY

### bootstrap git check-commit-msg

Validate a commit message against the commit policy (used by commit-msg hook)

- Usage: `bootstrap git check-commit-msg FILE`
- Security class: READ_ONLY

### bootstrap git check

Git Guard decision for commit|push|merge|rebase|cherry-pick (used by hooks)

- Usage: `bootstrap git check OPERATION [--branch B] [--consume]`
- Security class: READ_ONLY

## Company

### bootstrap research add

Record a research source you verified (title, URL, excerpt)

- Usage: `bootstrap research add --title T (--url U | --reference R) --excerpt E [--retrieved YYYY-MM-DD] [--limitations L]`
- Security class: LOCAL_WRITE

### bootstrap research list

List recorded research sources and research capability

- Usage: `bootstrap research list`
- Security class: READ_ONLY

### bootstrap research search

Search the web with the configured provider (needs approval for the provider host)

- Usage: `bootstrap research search "query" [--limit N]`
- Security class: EXTERNAL

### bootstrap research fetch

Fetch a web page and record it as a source (needs approval for the host)

- Usage: `bootstrap research fetch URL [--query "terms for the excerpt"]`
- Security class: EXTERNAL

### bootstrap knowledge list

List company knowledge entries with status and provenance

- Usage: `bootstrap knowledge list [--status VERIFIED|UNVERIFIED|DEPRECATED]`
- Security class: READ_ONLY

### bootstrap knowledge add

Add a knowledge entry stated by you (human provenance)

- Usage: `bootstrap knowledge add KIND "statement"`
- Security class: LOCAL_WRITE

### bootstrap knowledge verify

Mark a knowledge entry VERIFIED (human, interactive terminal only)

- Usage: `bootstrap knowledge verify ID`
- Security class: SENSITIVE

### bootstrap deliverable list

List versioned deliverables and their evidence levels

- Usage: `bootstrap deliverable list [--all]`
- Security class: READ_ONLY

## Providers

### bootstrap provider list

List AI and agent execution providers with configuration status and capabilities

- Usage: `bootstrap provider list`
- Security class: READ_ONLY

### bootstrap provider check

Health-check providers and discover models (network calls only to configured providers)

- Usage: `bootstrap provider check [--json]`
- Security class: READ_ONLY

### bootstrap provider show

Show one agent execution provider: version, authentication and every capability (supported or not)

- Usage: `bootstrap provider show ID`
- Security class: READ_ONLY

### bootstrap ai ask

Send a prompt through the AI Service (selection, guard, redaction, usage tracking)

- Usage: `bootstrap ai ask "prompt" [--provider ID] [--complexity low|medium|high] [--local]`
- Security class: EXTERNAL

### bootstrap usage

Usage and estimated cost per provider, model and task

- Usage: `bootstrap usage`
- Security class: READ_ONLY

## Installation

### bootstrap install

Inspect, preview or apply a non-destructive installation of integrations

- Usage: `bootstrap install [--mode inspect|preview|install|repair|uninstall] [--claude-code] [--codex] [--git-hooks] [--all]`
- Security class: SENSITIVE
- inspect and preview are read-only. install, repair and uninstall require an approval for install.apply / install.uninstall on this workspace; existing files are never overwritten: content is appended in marked blocks or merged, with backups and a rollback manifest.

### bootstrap update

Detect version and preview or apply the migration of a v2 installation to the current format (explicit approval required to apply)

- Usage: `bootstrap update [--apply] [--rollback BACKUP_ID]`
- Security class: SENSITIVE

## Web UI

### bootstrap web enroll

Print a one-time code to enroll a passkey for the web UI (human, interactive terminal only)

- Usage: `bootstrap web enroll [--ttl MINUTES]`
- Security class: SENSITIVE
- The code (100 bits, single use, 10 minutes by default, at most 60, burned after 5 wrong tries) is typed on the web sign-in page together with the approver passphrase, then the browser creates the passkey (user verification required). A new code replaces any previous one.

### bootstrap web status

Show the web UI authentication state (passkeys, enrollment, TOTP, mode)

- Usage: `bootstrap web status`
- Security class: READ_ONLY

### bootstrap web credentials

List passkeys, revoke one, or seal the passkey store (revoke and seal: human, interactive terminal, approver passphrase)

- Usage: `bootstrap web credentials list | bootstrap web credentials revoke CREDENTIAL_ID | bootstrap web credentials seal`
- Security class: SENSITIVE
- Revoking a passkey also ends every web session. In daemon mode the approval daemon holds the passkeys and checks the passphrase itself. In-process mode: the passkey store is sealed with a key derived from the approver passphrase; "seal" re-seals it after you reviewed the listed passkeys (a store from before cycle 2.16, or one that fails its seal check).

### bootstrap web totp

Enable or disable the TOTP sign-in fallback (human, interactive terminal, approver passphrase)

- Usage: `bootstrap web totp enable | bootstrap web totp disable`
- Security class: SENSITIVE
- Opt-in. TOTP sign-in also asks for the approver passphrase. A TOTP session can read and start or message missions, but every approval decision still needs a passkey confirmation. The secret is shown once on this terminal and kept in BOOTSTRAP_HOME/web (0600).

### bootstrap web sessions

End every web UI session at once

- Usage: `bootstrap web sessions revoke`
- Security class: SENSITIVE
