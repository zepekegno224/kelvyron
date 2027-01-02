# Objective delivery

`kelvyron plan "objective"` in GENERIC mode starts the `objective-delivery` workflow (version 2.0.0). You give the objective and decide twice: once on the plan with its tasks, once on the result. KELVYRON does the rest with the autopilot (docs/autopilot.md).

```
clarify -> plan -> breakdown -> [plan and tasks approval] -> create tasks -> the tasks -> [acceptance]
```

1. **Clarify** and **plan** (project-manager): scope, constraints, open questions, then a plan.
2. **Breakdown** (project-manager): the plan becomes a list of executable tasks. The plan is in the context of this step.
3. **Plan and tasks approval** (`plan-and-tasks-approval`): the one decision gate before the work. The person reads the plan and the proposed tasks (both are saved as deliverables, and the Objectives page shows them before the decision). The approval request lists the tasks ("Approving creates 4 tasks that then run by themselves: outline (document); draft (deliverable) after outline; ..."). Nothing is created before the approval; rejecting it stops the run.
4. **Create tasks**: the approved tasks are created in the run, each with the agent scoped for its type, its dependencies and its acceptance criteria. Tasks without a dependency get the plan and the breakdown as context. A final gate, **Acceptance of the delivered work**, is added after the last tasks. The document of this step says what covers the agent runs of these tasks: the decision of the person, or the autonomy mandate when the agents approved the plan.
5. The autopilot runs the created tasks: each one starts as soon as its dependencies are done, independent ones run in parallel, and every task still goes through the Execution Guard.
6. **Acceptance**: the result is accepted, and the run is COMPLETED. You accept it, or the agents do under a mandate (see below); every page says which.

### What the one decision covers

Approving the plan and its tasks also lets the agents run the created tasks that run as agent missions (`implementation`, which changes files, and `code-review`): for each of them the create step requests an `agent.execute` approval on `task:<id>` and grants it from the gate approval (`ApprovalEngine.grantDerived`). The request text says so before the person decides. Such a derived grant:

- covers only `agent.execute` (SENSITIVE) on one task of this run, and only from a `decision.approve` on `gate:<this run>:plan-and-tasks-approval` that a human granted through a trusted channel (terminal or web passkey);
- keeps who approved and through which channel, with `derivedFrom` set to the gate approval, and is audited as `approval.derived`;
- is valid 7 days for at most 5 uses (the run and its retries);
- runs inside the agent sandbox and the run budget, like any mission.

It also covers the remote model calls of the created tasks: before a created task runs, each remote provider its call may use (primary, escalation, fallbacks) gets an `ai.invoke.remote` grant derived from the gate approval, bound to that task (`context.taskId`; valid 1 day, 10 uses). A call for another task, or with no task, still asks.

It never covers anything else: destructive operations, pushes, deploys and any other external operation still ask. With the separate approver identity (`security.approver.mode = "daemon"`) the approval daemon signs each derived grant itself (operation `derive`), after checking that the decision it comes from is one it signed for a person, is still in its ledger, not revoked, and less than 7 days old; when it refuses, each agent run asks for its own approval, and the create step says so (`approval.derived.refused`).

### Who reviews the code

A `code-review` task of the plan is made by an agent provider other than the one that writes the work it checks, when another one is installed and logged in: with Claude Code as the default provider, Codex reviews, and the other way round (a review by the author is not independent). The choice is made when the tasks are created: the reviewer is set on the task (`executionPolicy.provider`, with `independentOf` naming the providers of the work), audited `review.independent`, and the list of created tasks says it ("made by codex, independent of claude-code"). It is left alone when a person assigned the review agent a provider (`providers.agents.assignments`), and when no other provider is usable the review runs on the default provider as before, which the created-tasks note and the Objective page say. A reviewer that fails on its side is not replaced silently by the author: the task waits for a retry. The `cross-provider-review` workflow remains the way to have a change implemented and reviewed by two chosen providers, with the consolidation of both.

A review does not stop at checking that the code follows the plan. The reviewer is told to try limit values (empty, zero, negative, very large or very small numbers, many digits, unusual text) on the real command, with the input given through a pipe since it cannot create files, to check that the results agree with each other, and to take one by one the decisions of the plan that lose information (rounding, truncation, default value, limit): a decision that gives a wrong or misleading result is a finding even when the code applies it exactly. The summary of the review says what was tried for each decision. This makes such defects more likely to be found, not certain: the acceptance of the delivered work stays with the person.

A reviewer runs read-only: it cannot create a file or a temporary directory, start a server or use a browser. The plan, its breakdown and the critic of the plan are told so: a check that needs to write, serve or browse is a test that the implementation task writes, asked for as `` `<command>` passes``, which KELVYRON runs before the review. A criterion the reviewer still could not check is reported as such (`"met": null`), and the review is then not a success: see docs/provider-reference.md, "Criteria of a review".

The critic of the plan and its author are told to keep the criteria KELVYRON checks itself (`` `<command>` passes``, `<path> contains "<text>"`). This is an instruction to an agent, not a guarantee: when KELVYRON ran no test and no command on the code of a run, the page of the objective says so, at its acceptance and once delivered.

### Request changes instead of rejecting

While the plan and its tasks wait for the decision, the person can send them back with a comment: "Request changes" on the Objectives page (`POST /workflow-runs/{id}/revise`) or `kelvyron objective revise RUN_ID --text "what to change"`. The pending request is withdrawn (REVOKED with `withdrawn: true`, audited `approval.withdrawn`), the gate goes back to READY, and at its next run the author (project-manager) revises the plan and the task list with the comment. Both are saved as new versions of their deliverables and checked with the same rules as a breakdown. Then the person decides again (or the agents deliberate, under a mandate). Nothing is created meanwhile. Sending a plan back grants nothing, so it needs a signed-in session but no passkey; it is refused from inside an agent session. Audited `objective.changes_requested`.

The delivered work can be sent back the same way while it waits for acceptance: "Request changes" on the Objective page, where the person ticks the delivered tasks to redo (all ticked at first), `POST /workflow-runs/{id}/revise` with `tasks` (their keys), or `kelvyron objective revise RUN_ID --text "..." --tasks draft,faq` (every delivered task without `--tasks`). The pending request is withdrawn, the acceptance that waited is superseded (CANCELLED, `decision: "REWORK"`, `decidedBy: "person"`), and the agents redo each chosen task as an agents' rework does: a new version `work:<key>~r<n>` after the version it redoes and after the new version of any task it depends on, with the original objective, the comment and the previous result, then a new acceptance `delivery-acceptance~r<n>` after them. That acceptance is decided by the person, or reviewed by the agents again under a mandate (even after they escalated). A person can send the work back at most 5 times per objective; these do not count against the agents' 2 reworks. Audited `objective.rework_requested` and `deliberation.rework` (`by: "person"`).

One task can also wait for a person on its own: it changed files that tools run or obey, it asks for a human review, or the checks could not settle it. Its page and the page of the objective show why, what the agent says it did, the files to read first, and two answers. "Accept this result" is confirmed with the passkey. "Send back with this comment" gives the task back to its agent with the comment; the files stay as the previous run left them, and the new result comes back to the person, never to the agents' critic. At most 5 times per task, and not for a task done in its own worktree. After either answer the run goes on by itself, unless its autopilot was paused. In a terminal: `kelvyron task review TASK_ID --accept` or `--send-back --note "what to change"`.

The page shows what changed in each file (`runtime/core/orchestrator/review-changes.mjs`). The first files to read are open; the others open on a click.

- Each file is compared with the last version saved in git (`HEAD`). What was already changed before the task and not committed yet is therefore shown too, including the work of earlier tasks of the same objective. Without a saved version, the file is shown as it is.
- Known forms of passwords and keys are masked. A change inside a masked value still shows as a changed line. Files that usually hold secrets (`.env`, `.npmrc`, keys) are never shown.
- A file over 512 KB or 20 000 lines, or that is not text, is not shown, and the page says so. At most 1500 lines are shown per file, with the number of those left out. Characters that are invisible or reorder the text are made visible.
- A link is named with its target and never followed.
- Accepting covers what was read: when one of the files opened on the page changed since, nothing is accepted and the file is shown again. Files that were not opened are not checked this way; the page says how many of the files to read were not opened, and does not prevent the decision.
- Each list names at most 50 files. The others are read in the project folder.

### The agents decide between themselves

When an objective is started with "Let the agents decide between themselves" (checked by default on the web form, `kelvyron plan "..." --agents-decide` in a terminal), the person grants an autonomy mandate for this run: a `run.autonomy` approval (SENSITIVE) on `run:<id>`, valid 7 days, confirmed with the passkey (or by the decision window) on the web, with the approver passphrase in an interactive terminal. Authority never comes from an agent: every step the agents then take alone is a grant derived from the mandate (`ApprovalEngine.grantDerived`), that keeps the person and the channel, names the mandate in `derivedFrom`, and is audited `approval.derived`.

Under a mandate:

| Step | Who decides |
| --- | --- |
| Plan gate: plan and tasks, the implementation plan of a software delivery, or the plan of a generic plan | A critic (product-owner, on another AI provider when one is configured) reviews the plan, its technology choices and, when there is one, the task list against the objective. When it agrees, the gate is approved from the mandate (`decidedBy: "agents"`, with the deliberation record). When it asks for changes, the author revises the plan, at most 2 times: the project-manager revises the plan and the tasks; for a software delivery, which has no task list, the tech-lead revises the implementation plan; for a generic plan, its author (project-manager) revises it. If they still disagree, the person decides: the request says that the last objection has no answer (no revision follows it) and states it; the earlier exchange, the author's answers included, is read on the Objectives page. |
| Acceptance gate | The critic (qa-engineer when code changed, product-owner otherwise) reviews the delivered work against the objective and every criterion. A code review that asks for changes does not leave the work finished: the critic has it redone, unless what it asks is wrong or outside the objective, and says why. It reads the final deliverables first and whole (the tasks no other task depends on, and what such a review checks; up to 12 000 characters each), then the intermediate work shortened to share what is left of 24 000 characters. For a task with no written content of its own (code, code review), it reads the summary, the review verdict and findings, the evidence given for each criterion, the tests KELVYRON ran, the commands the agent reported and its limitations. It never sends a code review back to obtain a check a read-only reviewer cannot make: when that check matters, the implementation task is redone with a test for it. When it agrees, the run is accepted from the mandate. When it does not, it names the tasks to redo: the agents redo them (a new version of each task, `work:<key>~r<round>`, with the critique in its objective and the previous version as a dependency, so its result is in the context; a task that depends on a redone task waits for the new version), then a new acceptance gate (`delivery-acceptance~r<round>`) reviews the work again. The superseded gate is cancelled with the reason, never approved. At most 2 reworks (`MAX_REWORKS`); after that, or when the critic names no task, the person decides with the critique. Audited `deliberation.rework`. |
| Work of a software delivery | No decision here: with or without a mandate, the coding agent and the final review are given the approved plan, in its last revision. |
| Final review of a software delivery | It has no acceptance step. The review lists in `mustFix` what has to change before the work is used (optional improvements stay recommendations). The agents then fix it, run the quality gates and review again (`implement~r<n>`, `verify~r<n>`, `review~r<n>`, audited `review.fixes.scheduled`), at most 2 times; what is still listed after that stays in the review document ("To fix before use", audited `review.fixes.left`). Without a mandate nothing is added: the person reads the list. |
| A result the checks left undecided | The critic settles it (validation method `agents`, audited `deliberation.review`). Never for executable configuration changes or a task whose policy asks for a human review. |
| Agent runs and remote model calls of the run | Derived from the mandate, as for the one decision. |
| Web research of the run's research tasks | Derived from the mandate, never from the approval of the plan and its tasks: one `research.web` grant per host contacted (the search host, then each page read), bound to the task, one use, 30 minutes. At most one search and `research.maxFetchPerTask` pages per task. Private and local addresses stay refused unless the global `security.allowPrivateResearchHosts` allows them. The hosts used are listed on the task (`webResearch.coveredByMandate`). |
| Technology choices of the plan | Decided with the plan (see "Technology choices"). |
| Executable configuration changes, a new dependency among them | Always the person: the task waits for a human review (docs/security.md). |
| Destructive operations, push, deploy, other external operations (web research apart) | Always the person. |

The deliberation is kept on the run (`run.deliberation[gate]`: critiques, revisions, escalation, the last 30 entries) and shown on the Objective page ("How the agents decided"). Revoking the mandate ("Take back the decisions", or `kelvyron approval revoke ID`) revokes the grants derived from it that are still usable; the next decisions ask the person. With the separate approver identity (`security.approver.mode = "daemon"`) the person signs the mandate with the approval daemon: in a terminal, `kelvyron plan --agents-decide` asks for the approver passphrase, which the daemon verifies; on the web, the objective is created with the mandate pending and the person approves it on the Objective page with their passkey, which the daemon verifies, and the run then starts (rejecting it starts the run with the person deciding). The same pending mandate can be decided in a terminal instead (`kelvyron approve ID`, or `kelvyron approval reject ID`): the run waits for that decision (`run.awaitingMandate`), and once it is taken the run's autopilot is turned on, by the terminal command or at the next pass of the autopilot (`kelvyron serve`, `kelvyron autopilot watch`), audited `autonomy.decided.start`. A run a person paused meanwhile stays paused. Whatever the channel, a mandate is granted for 7 days, once: a terminal refuses `--expires` or `--uses` for it. The daemon then signs every grant derived from the mandate (operation `derive`) after checking, in its own ledger, that the mandate is still valid, and the same limits as above (docs/security.md, "Separate approver identity"). Revoking the mandate is recorded by the daemon, which then refuses every grant derived from it, even if the local approval store is restored from a copy.

Who the critic is. The critic (and the author when it revises the plan) is called like an analysis task (`providers.ai.useAgentsForAnalysis`, docs/provider-reference.md): an AI provider with an API key when one is configured; without one (`auto`, the default) or with `always`, a read-only sandbox mission of an agent provider that is installed and logged in (Claude Code or Codex), another one than the provider that wrote the work when both are available (Codex judges Claude Code's work, and the reverse). The mission changes no file, runs on an `agent.execute` grant derived from the mandate on the gate (or the task it settles), and answers with the same JSON as the AI path, checked against the same schema and rules: an answer outside them, or a mission that ends without its result block, gets one more attempt with the problems listed (audited `deliberation.answer.refused`), then the person decides, with the reason. The summaries of the agents are put on one line before they enter an approval request. With neither an API key nor a usable agent provider, the critic cannot review and the person decides.

Limits: an agent's question during a task goes to the person, even under a mandate: the task waits, BLOCKED, until a person answers (`kelvyron task answer`, or the web UI; docs/security.md, "Agent questions"). The answer amends the task for the critics too; files outside the task are changed only if the person allows them. After 2 reworks the acceptance is not redone automatically (the person decides), and a critic that cannot answer (provider error, invalid answer) hands the decision to the person.

### Technology choices

The plan lists the technologies the work uses or adds, in a `technologies` field next to its content: language, runtime, framework, library, database or storage, test tool, external service. Each one has a `name`, its `purpose`, the `reason` for it and the `alternatives` set aside (at most 15 technologies, 5 alternatives each). The planner keeps what the objective or the project already imposes and prefers what the project already uses and the standard library over a new dependency. To impose a technology, write it in the objective ("Node 24, no dependency, tests with node --test").

They are approved with the plan:

- they are in the plan deliverable ("Technology choices", also in its PDF) and, when a person approves the plan and its tasks, named in the approval request ("Technology choices: Node.js 24, node:test. Approving creates ...");
- to change one, "Request changes" with a comment ("use SQLite instead of a JSON file"): the author revises the plan, the list and the tasks;
- under a mandate the critic reviews them with the plan (a technology that does not fit, or a task that needs one the plan does not list, is a reason to revise), and the agents approve them with it. A mandate signed before this, whose text says the technology choices still ask the person, keeps that term: the person decides the plan gate, with the list and the critic's agreement.

The created tasks get the approved list in their context ("use these; adding another technology needs the person's approval"). An executable configuration change, such as a new dependency in `package.json`, still needs a person's review whatever the mandate (docs/security.md).

### Is the folder up to date?

Agents that start from an old version give work that has to be done again. When the form of a new objective opens, and when `kelvyron plan` runs, KELVYRON asks the git remote of the project folder whether it has a newer version (`runtime/adapters/git/remote-state.mjs`).

- It compares the folder with the default branch of the remote, and with the branch the current one follows. A branch of your own that is up to date with itself but older than the shared version is therefore told so.
- When something is missing, the form shows it with the command that gets it (`git pull --no-rebase origin main`), and the button reads "Start anyway". `kelvyron plan` prints a warning before it asks or creates anything, then goes on. KELVYRON never runs that command: merging can conflict with your own work.
- The number of commits is shown only when git already knows it: nothing is downloaded to count them.
- When the remote does not answer within 8 seconds, refuses access or cannot be reached, the page says that the check could not be made. It never prevents a start. A folder without git or without a remote says nothing.
- It uses the access git already has for that remote, and never asks for a password. From `kelvyron serve`, a remote that needs an SSH key with a passphrase is checked only if an SSH agent is available to the service.
- The check is made at the start only: a version pushed while the agents work is not noticed.
- `kelvyron config set git.checkRemote false` turns it off for a project; the remote is then never contacted.

### Is a login about to end?

An agent works with a login that it cannot renew (docs/security.md, "Codex ChatGPT login inside the sandbox"). When the login ends, the missions of that agent are refused, and the objective stops and waits. When the form of a new objective opens, when it is sent, and when `kelvyron plan` runs, KELVYRON therefore looks at the end date of the Codex login.

- Within two hours of the end, or after it, the form shows the date and the command that signs in again, `codex login`, and the button reads "Start anyway". `kelvyron plan` prints a warning and goes on.
- Only the date is read, on this computer. Nothing is contacted, and nothing else of the login file leaves the check.
- Starting Codex once is not enough: it renews its login by itself only in the last five minutes (codex-cli 0.180).
- The date is also on the Providers page, at any time.
- Nothing is said when Codex is not installed, has no such login, or uses only an API key. The Claude Code login is not covered.

### Plan only

`kelvyron plan "objective" --workflow generic-plan` stops at the plan: clarify, plan and plan approval, nothing is created or executed. Under a mandate the agents decide that approval too, as the other plan gates.

## The task list

The breakdown step answers with the usual work fields plus `tasks`:

```json
{ "key": "draft", "title": "Write the draft", "type": "deliverable", "objective": "...",
  "acceptanceCriteria": ["..."], "dependsOn": ["outline"], "files": ["docs/guide.md"], "agent": "content-writer" }
```

A proposal is refused, and the model is asked again, when:

| Rule | Limit |
| --- | --- |
| Number of tasks | 1 to 12. The planner is asked for as few as the work needs: each task is a separate agent session and another run of the tests, so a change one agent can make in one session is one implementation task (code, tests, documentation) and one code review |
| key | lowercase letters, digits and hyphens, unique |
| title | required, at most 200 characters |
| type | analysis, research, document, deliverable, planning, review, implementation, code-review (no operation, deployment or external action) |
| acceptanceCriteria | 1 to 8 |
| dependsOn | only keys of the list, no task depending on itself, no cycle |
| files | at most 20 relative paths inside the project (no absolute path, `~` or `..`) |
| agent | optional preference; some agent must be scoped for the type |
| research | research tasks only, optional: `{"urls": [...], "query": "..."}` with at most 3 http(s) addresses (no user or password in them) and one line of at most 120 characters. KELVYRON reads those pages first, then runs that search, before the task (see docs/startup-mode.md, web research); they are part of the task list the person or, under the mandate, the critic approves |

The same checks run again when the tasks are created, so a proposal changed after its approval is refused (the create step fails with the reason and nothing is created). Creation is idempotent: running the step again does not duplicate tasks.

## In the run

The created tasks appear in the run after the steps of the definition, with keys `work:<key>` and `delivery-acceptance` (`run.taskMap`, `run.dynamicSteps`). The run page and the Control center show them as stages with their dependencies, and each gate shows its approval (pending, approved, rejected).

## Audit

`workflow.steps.added` (run, number of steps), `delegation.created` (the created tasks and their agents), the decision gates (`approval.*`), `approval.derived` (an agent run, a remote model call or a gate covered by the plan and tasks approval or by the mandate) or `approval.derived.refused`, `autonomy.granted`, `deliberation.critique`, `deliberation.revised`, `deliberation.escalated`, `deliberation.review`, `approval.withdrawn`, `objective.changes_requested`, and the usual task and autopilot events.
