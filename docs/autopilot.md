# Autopilot

A workflow run on autopilot advances by itself. You give the objective, decide at the gates, and watch. KELVYRON starts each task as soon as its dependencies are done, with the agent the workflow assigns to it, and runs independent tasks in parallel.

## What it does

- New runs (`kelvyron plan "objective"`) have the autopilot on by default, with a budget of $15 per run. `kelvyron plan ... --no-autopilot` leaves a run to be started by hand.
- A supervisor runs inside `kelvyron serve` (the `kelvyron-web` service). Every 5 seconds, and at once after a web action, it looks at the runs whose autopilot is on and starts `orchestrator.runWorkflow` for those with ready tasks: the same loop as `kelvyron run --workflow RUN_ID`. Without `kelvyron serve`, `kelvyron autopilot watch` runs the same supervisor in a terminal until Ctrl+C.
- In GENERIC mode the run goes from the objective to the delivered work: plan, task list, the tasks themselves, then a final acceptance. A person decides twice: on the plan with its tasks, and on the result. Under a mandate the person granted, the agents can take these decisions between themselves (docs/objective-delivery.md).
- Every task still goes through `runTask` and the Execution Guard. No approval is skipped: SENSITIVE, DESTRUCTIVE and EXTERNAL operations and decision gates still wait for a person.
- The setting is stored on the run (`run.autopilot`), not in the server's memory. It survives restarts, and a run resumes whichever way its blocker was lifted: a web approval, `kelvyron approval grant`, a retry, an interruption recovered at start.

## When it stops

| Situation | What happens |
| --- | --- |
| A decision gate or an approval is needed | The task is BLOCKED; nothing restarts it. When the approval is granted (web or CLI), the run continues. |
| A task waits for a human review | Same: it continues once the review is accepted. |
| A task fails | It is not READY, so nothing loops on it. Retry it; the run continues. |
| Chains that complete nothing | They back off (30 s, then 60 s...). After 3 in a row the autopilot is paused with the reason. |
| The run's spend reaches its budget | The autopilot is paused before the next step: "Budget reached: $X spent of the $Y allowed for this run". |
| A person pauses it | Web "Pause autopilot" or `kelvyron autopilot off RUN_ID`: the running step is cancelled (web) or the chain stops before its next step (CLI), and nothing else starts. |
| AGENT_FIRST mode | The supervisor does nothing: an unconfined agent session drives. |

Spend is the cost of the run's calls from the usage ledger: the cost the provider reported (Claude Code reports one; on a subscription it is the provider's estimate, not a charge), else KELVYRON's estimate from token counts and configured prices. Calls with neither (a local model without pricing) count as $0 and are shown as "calls without a cost".

## Errors, retries and what waits for you

| Failure | What happens |
| --- | --- |
| A passing error (rate limit, time limit, provider unavailable, network lost) of a task that changes nothing (AI task, read-only agent mission, code review) | Retried by itself after 1 minute, then 2 minutes (doubled, at most 15; 1 then 5 minutes when the network was lost), up to 2 times and within the task's own retry budget. A retried read-only mission uses another agent provider when one can run it (never instead of a provider a person chose for the task). Audited `task.retry.scheduled` and `task.retry.auto`. |
| A passing error of an agent task that may have changed files | Its agent session is continued after the same delays and within the same limits: the agent is told it was interrupted and looks at its files before going on, and what it changed before the interruption is checked against its scope together with the rest. Without a session to continue, the task is started again only when it changed nothing. |
| The same, when the interrupted agent changed files outside its scope or executable configuration | The task waits for you: you look at it first. |
| The same error after the automatic retries, or any other error (authentication, an output the model could not get right, a failed validation) | The task waits for you, with the reason, a Retry button (Home, the objective and the task) and `kelvyron task retry`. |
| A task that may have changed files and is not run by an agent (operation) | Never retried automatically. |
| An execution still running beyond its time limit (times `resources.taskTimeoutExtension`) plus 5 minutes | Listed as stalled. |
| An approval pending for more than 24 hours | Listed again as waiting for long. |

**Time limit of an agent.** `resources.taskTimeoutMs` (10 minutes by default) counts the time the agent could work: a time the computer was asleep is not counted. At the limit, an agent that wrote something in the last minutes (the last quarter of the limit, 3 minutes at most) is still at work and goes on while it writes, up to `resources.taskTimeoutExtension` times the limit (3 by default, 1 for a strict limit).

**Lost network.** An agent that cannot reach its provider (computer asleep, Wi-Fi changed, offline) fails with the class `NETWORK` and says so. Agents blame the proxy and its credentials in that case; they are not the cause. The retries cover a short loss (about a quarter of an hour, counting the runs); after that the task waits for you.

A continued session needs an `agent.execute` approval with a use left, as derived from the plan approval or the mandate (5 uses); a single-use approval asks you again. `autopilot.retry.resumeWrites: false` keeps every task that may have changed files waiting for you.

Within one attempt the AI layer already retries a passing error and falls back to the next configured model or provider.

`kelvyron attention` lists what waits for you: approvals, failed tasks (and why they are not retried), reviews, paused runs with the reason, stalled executions, old approvals, then the retries scheduled. The web Home page ("Needs you now") and the header bell show the same list. In Settings, "Turn on desktop notifications" shows a browser notification for each new item while the interface is open (nothing leaves the computer).

## Working without watching the screen

The autopilot starts the work; approvals decide how often it stops for you. Three settings give the agents more room, from the narrowest to the widest.

1. A mandate for one run (recommended). Start the objective with `kelvyron plan "objective" --agents-decide` (any workflow, also `--workflow ID`), or keep "Let the agents decide between themselves" checked on the web form. You confirm once, with the approver passphrase or your passkey; the mandate covers that run for 7 days. Every agent run and remote model call of its tasks, and the web requests of its research tasks (one host and one use at a time), is then granted from the mandate, a critic decides the plan (its technology choices included) and the acceptance gates, and you are asked only when the agents do not agree, when an agent asks a question, when a task changes executable configuration (a new dependency in `package.json`, for example), and for destructive, push, deploy and other external operations. Revoke it at any time (`kelvyron approval revoke ID`, or "Take back the decisions" on the web). A mandate cannot be added to a run that has started: cancel the run (`kelvyron workflow cancel RUN_ID`, and reject its pending approvals) and start the objective again with the mandate. Details: docs/objective-delivery.md, "The agents decide between themselves".
2. Budgets as the safety net. The run budget (`autopilot.budgetUsd`, or `kelvyron autopilot on RUN_ID --budget USD`) pauses the run when it is spent; `providers.agents.<id>.maxBudgetUsd` caps one mission and `resources.budgetUsd` the project. The default of $15 per run comes from a trial of 7 small code objectives, which cost an estimated $4.46 to $12.87 each, planning and reviews included: set a lower one to be asked sooner. The model and effort used per task complexity lower the spend itself (docs/provider-reference.md, "Cost: models, effort and cost policy").
3. Global pre-authorization (`security.preAuthorized` in the global config): an action listed there needs no approval in any project, for example `ai.invoke.remote`. It applies everywhere and has no expiry, so prefer a mandate for agent runs (`agent.execute`). DESTRUCTIVE actions can never be listed.

To come back only when needed: `kelvyron attention` (or the web Home page, "Needs you now") lists what waits for a person, and Settings, "Turn on desktop notifications", shows each new item while the interface is open. The runs advance only while `kelvyron serve` (the `kelvyron-web` service) or `kelvyron autopilot watch` runs.

## Commands

```
kelvyron autopilot status [--all]              runs, autopilot, budget, spend, why paused
kelvyron autopilot on RUN_ID [--budget USD|none]   people only (refused to an agent session)
kelvyron autopilot off RUN_ID
kelvyron autopilot watch                       the supervisor in this terminal
kelvyron serve --no-autopilot                  serve without the supervisor
```

In the web UI, the run page and the Control center run sheet show the autopilot (on, running, paused and why) with its budget and spend, and a "Turn autopilot on" or "Pause autopilot" button for a signed-in person. The workflows list marks runs on autopilot next to their status.

## Settings

Global config or a trusted project config (never an untrusted project file):

```
autopilot.enabledByDefault   true      new runs get the autopilot on
autopilot.budgetUsd          15        default budget per run, in US dollars; null for none
autopilot.intervalMs         5000      supervisor pass interval
autopilot.maxIdleChains      3         chains without progress before pausing
autopilot.idleBackoffMs      30000     first back-off, doubled each time
autopilot.maxParallelRuns    2         runs advanced at the same time by one supervisor
autopilot.retry.enabled      true      automatic retries of passing errors
autopilot.retry.resumeWrites true      continue the agent session of an interrupted task that writes
autopilot.retry.maxAuto      2         automatic retries per task
autopilot.retry.baseDelayMs  60000     first delay, doubled each time
autopilot.retry.maxDelayMs   900000    longest delay
autopilot.stallGraceMs       300000    beyond the longest task time (limit times extension) before an execution is listed as stalled
autopilot.staleApprovalHours 24        before a pending approval is listed again
```

Concurrency inside a run stays bounded by `resources.maxConcurrency` and the per-provider limits.

## Audit

`autopilot.on` and `autopilot.off` (who, budget, reason), `autopilot.chain.start` and `autopilot.chain.end` (trigger, outcome counts, aborted, why it stopped), `workflow.stopped` (budget or pause before a batch), and `web.autopilot.paused` when the web supervisor paused a run.
