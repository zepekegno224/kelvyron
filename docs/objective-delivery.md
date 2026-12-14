# Objective delivery

`bootstrap plan "objective"` in GENERIC mode starts the `objective-delivery` workflow (version 2.0.0). You give the objective and decide twice: once on the plan with its tasks, once on the result. Bootstrap does the rest with the autopilot (docs/autopilot.md).

```
clarify -> plan -> breakdown -> [plan and tasks approval] -> create tasks -> the tasks -> [acceptance]
```

1. **Clarify** and **plan** (project-manager): scope, constraints, open questions, then a plan.
2. **Breakdown** (project-manager): the plan becomes a list of executable tasks. The plan is in the context of this step.
3. **Plan and tasks approval** (`plan-and-tasks-approval`): the one decision gate before the work. The person reads the plan and the proposed tasks (both are saved as deliverables, and the Objectives page shows them before the decision). The approval request lists the tasks ("Approving creates 4 tasks that then run by themselves: outline (document); draft (deliverable) after outline; ..."). Nothing is created before the approval; rejecting it stops the run.
4. **Create tasks**: the approved tasks are created in the run, each with the agent scoped for its type, its dependencies and its acceptance criteria. Tasks without a dependency get the plan and the breakdown as context. A final gate, **Human acceptance of the delivered work**, is added after the last tasks.
5. The autopilot runs the created tasks: each one starts as soon as its dependencies are done, independent ones run in parallel, and every task still goes through the Execution Guard.
6. **Acceptance**: a person accepts the result, and the run is COMPLETED.

### What the one decision covers

Approving the plan and its tasks also lets the agents run the created tasks that run as agent missions (`implementation`, which changes files, and `code-review`): for each of them the create step requests an `agent.execute` approval on `task:<id>` and grants it from the gate approval (`ApprovalEngine.grantDerived`). The request text says so before the person decides. Such a derived grant:

- covers only `agent.execute` (SENSITIVE) on one task of this run, and only from a `decision.approve` on `gate:<this run>:plan-and-tasks-approval` that a human granted through a trusted channel (terminal or web passkey);
- keeps who approved and through which channel, with `derivedFrom` set to the gate approval, and is audited as `approval.derived`;
- is valid 7 days for at most 5 uses (the run and its retries);
- runs inside the agent sandbox and the run budget, like any mission.

It never covers anything else: destructive operations, pushes, deploys and remote model calls (`ai.invoke.remote`, EXTERNAL, asked per provider) still ask. With the separate approver identity (`security.approver.mode = "daemon"`) no grant is derived (every grant is signed by the approver); each agent run asks for its own approval, and the create step says so (`approval.derived.refused`).

### Runs started with version 1.0.0

Runs started before 2.0.0 keep their three decisions (plan approval, task list approval, acceptance) and run to the end as they were planned; their views keep the steps that the current definition no longer has.

`bootstrap plan "objective" --workflow generic-plan` keeps the previous behavior: plan and plan approval only, nothing is created or executed.

## The task list

The breakdown step answers with the usual work fields plus `tasks`:

```json
{ "key": "draft", "title": "Write the draft", "type": "deliverable", "objective": "...",
  "acceptanceCriteria": ["..."], "dependsOn": ["outline"], "files": ["docs/guide.md"], "agent": "content-writer" }
```

A proposal is refused, and the model is asked again, when:

| Rule | Limit |
| --- | --- |
| Number of tasks | 1 to 12 |
| key | lowercase letters, digits and hyphens, unique |
| title | required, at most 200 characters |
| type | analysis, research, document, deliverable, planning, review, implementation, code-review (no operation, deployment or external action) |
| acceptanceCriteria | 1 to 8 |
| dependsOn | only keys of the list, no task depending on itself, no cycle |
| files | at most 20 relative paths inside the project (no absolute path, `~` or `..`) |
| agent | optional preference; some agent must be scoped for the type |

The same checks run again when the tasks are created, so a proposal changed after its approval is refused (the create step fails with the reason and nothing is created). Creation is idempotent: running the step again does not duplicate tasks.

## In the run

The created tasks appear in the run after the steps of the definition, with keys `work:<key>` and `delivery-acceptance` (`run.taskMap`, `run.dynamicSteps`). The run page and the Control center show them as stages with their dependencies, and each gate shows its approval (pending, approved, rejected).

## Audit

`workflow.steps.added` (run, number of steps), `delegation.created` (the created tasks and their agents), the decision gates (`approval.*`), `approval.derived` (an agent run covered by the plan and tasks approval) or `approval.derived.refused`, and the usual task and autopilot events.
