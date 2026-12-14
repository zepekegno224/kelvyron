# Autopilot

A workflow run on autopilot advances by itself. You give the objective, decide at the gates, and watch. Bootstrap starts each task as soon as its dependencies are done, with the agent the workflow assigns to it, and runs independent tasks in parallel.

## What it does

- New runs (`bootstrap plan "objective"`) have the autopilot on by default, with a budget of $5 per run. `bootstrap plan ... --no-autopilot` leaves a run to be started by hand.
- A supervisor runs inside `bootstrap serve` (the `bootstrap-web` service). Every 5 seconds, and at once after a web action, it looks at the runs whose autopilot is on and starts `orchestrator.runWorkflow` for those with ready tasks: the same loop as `bootstrap run --workflow RUN_ID`. Without `bootstrap serve`, `bootstrap autopilot watch` runs the same supervisor in a terminal until Ctrl+C.
- In GENERIC mode the run goes from the objective to the delivered work: plan, task list, the tasks themselves, then a final acceptance. A person approves each of the three (docs/objective-delivery.md).
- Every task still goes through `runTask` and the Execution Guard. No approval is skipped: SENSITIVE, DESTRUCTIVE and EXTERNAL operations and decision gates still wait for a person.
- The setting is stored on the run (`run.autopilot`), not in the server's memory. It survives restarts, and a run resumes whichever way its blocker was lifted: a web approval, `bootstrap approval grant`, a retry, an interruption recovered at start.

## When it stops

| Situation | What happens |
| --- | --- |
| A decision gate or an approval is needed | The task is BLOCKED; nothing restarts it. When the approval is granted (web or CLI), the run continues. |
| A task waits for a human review | Same: it continues once the review is accepted. |
| A task fails | It is not READY, so nothing loops on it. Retry it; the run continues. |
| Chains that complete nothing | They back off (30 s, then 60 s...). After 3 in a row the autopilot is paused with the reason. |
| The run's spend reaches its budget | The autopilot is paused before the next step: "Budget reached: $X spent of the $Y allowed for this run". |
| A person pauses it | Web "Pause autopilot" or `bootstrap autopilot off RUN_ID`: the running step is cancelled (web) or the chain stops before its next step (CLI), and nothing else starts. |
| AGENT_FIRST mode | The supervisor does nothing: an unconfined agent session drives. |

Spend is the cost of the run's calls from the usage ledger: the cost the provider reported (Claude Code reports one; on a subscription it is the provider's estimate, not a charge), else Bootstrap's estimate from token counts and configured prices. Calls with neither (a local model without pricing) count as $0 and are shown as "calls without a cost".

## Commands

```
bootstrap autopilot status [--all]              runs, autopilot, budget, spend, why paused
bootstrap autopilot on RUN_ID [--budget USD|none]   people only (refused to an agent session)
bootstrap autopilot off RUN_ID
bootstrap autopilot watch                       the supervisor in this terminal
bootstrap serve --no-autopilot                  serve without the supervisor
```

In the web UI, the run page and the Control center run sheet show the autopilot (on, running, paused and why) with its budget and spend, and a "Turn autopilot on" or "Pause autopilot" button for a signed-in person. The workflows list marks runs on autopilot next to their status.

## Settings

Global config or a trusted project config (never an untrusted project file):

```
autopilot.enabledByDefault   true      new runs get the autopilot on
autopilot.budgetUsd          5         default budget per run, in US dollars; null for none
autopilot.intervalMs         5000      supervisor pass interval
autopilot.maxIdleChains      3         chains without progress before pausing
autopilot.idleBackoffMs      30000     first back-off, doubled each time
autopilot.maxParallelRuns    2         runs advanced at the same time by one supervisor
```

Concurrency inside a run stays bounded by `resources.maxConcurrency` and the per-provider limits.

## Audit

`autopilot.on` and `autopilot.off` (who, budget, reason), `autopilot.chain.start` and `autopilot.chain.end` (trigger, outcome counts, aborted, why it stopped), `workflow.stopped` (budget or pause before a batch), and `web.autopilot.paused` when the web supervisor paused a run.
