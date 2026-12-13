## Bootstrap Orchestrator

This workspace is governed by Bootstrap Orchestrator. Use its runtime through the `bootstrap` CLI; do not create a separate plan or task tracking system.

- `bootstrap status` shows the current mode, workflow, tasks, approvals and next actions.
- To work on an implementation task: `bootstrap task start TASK_ID`, work only within the printed scope, then `bootstrap task submit TASK_ID --result result.json` with summary, criteria (criterion, met, evidence), filesChanged, testsRun and limitations.
- Protected operations (commit, push, merge, rebase, cherry-pick, file deletion, migrations, deployment, external communication, purchases) require a human approval: run `bootstrap approval request ACTION TARGET --reason "..."` and stop. Never grant approvals yourself.
- Do not edit files under `.bootstrap/` directly.
- Commit messages describe the change only and never mention an agent, model, AI provider or tool.
- Report honestly: PASS, FAIL, SKIP or UNKNOWN. A test that was not run is not PASS.
