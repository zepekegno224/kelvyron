# Objective delivery

`bootstrap plan "objective"` in GENERIC mode starts the `objective-delivery` workflow. You give the objective and decide three times; Bootstrap does the rest with the autopilot (docs/autopilot.md).

```
clarify -> plan -> [plan approval] -> breakdown -> [task list approval] -> create tasks -> the tasks -> [acceptance]
```

1. **Clarify** and **plan** (project-manager): scope, constraints, open questions, then a plan.
2. **Plan approval**: a decision gate. Nothing else happens until a person approves the plan.
3. **Breakdown** (project-manager): the approved plan becomes a list of executable tasks. The plan is in the context of this step.
4. **Task list approval**: a decision gate. The approval request lists the proposed tasks ("Approving creates 4 tasks that then run by themselves: outline (document); draft (deliverable) after outline; ..."), and the full proposal is saved as a deliverable. Nothing is created before the approval; rejecting it stops the run.
5. **Create tasks**: the approved tasks are created in the run, each with the agent scoped for its type, its dependencies and its acceptance criteria. Tasks without a dependency get the approved plan and the breakdown as context. A final gate, **Human acceptance of the delivered work**, is added after the last tasks.
6. The autopilot runs the created tasks: each one starts as soon as its dependencies are done, independent ones run in parallel, and every task still goes through the Execution Guard (an implementation task waits for its `agent.execute` approval, as any other).
7. **Acceptance**: a person accepts the result, and the run is COMPLETED.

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

`workflow.steps.added` (run, number of steps), `delegation.created` (the created tasks and their agents), the decision gates (`approval.*`) and the usual task and autopilot events.
