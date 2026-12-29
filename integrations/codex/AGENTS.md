## KELVYRON

This workspace is governed by KELVYRON. Use its runtime through the `kelvyron` CLI; do not create a separate plan or task tracking system.

- `kelvyron status` shows the current mode, workflow, tasks, approvals and next actions.
- To work on an implementation task: `kelvyron task start TASK_ID`, work only within the printed scope, then `kelvyron task submit TASK_ID --result result.json` with summary, criteria (criterion, met, evidence), filesChanged, testsRun and limitations, plus `report` with any text the task asks you to write down (outputs, values): nothing outside this file is kept.
- Protected operations (commit, push, merge, rebase, cherry-pick, file deletion, migrations, deployment, external communication, purchases) require a human approval: run `kelvyron approval request ACTION TARGET --reason "..."` and stop. Never grant approvals yourself.
- Do not edit files under `.kelvyron/` directly.
- Commit messages describe the change only and never mention an agent, model, AI provider or tool.
- Report honestly: PASS, FAIL, SKIP or UNKNOWN. A test that was not run is not PASS.
