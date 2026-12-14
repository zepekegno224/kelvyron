---
name: kelvyron
description: Use the KELVYRON runtime (formerly Bootstrap Orchestrator) to inspect, plan, track and govern work in this workspace (software, business or startup). Use when the user asks to use KELVYRON or Bootstrap, plan or track work through it, run its workflows, or check approvals.
---

# Bootstrap Orchestrator (AGENT_FIRST)

Bootstrap is the orchestration and governance system for this workspace. You are an executor inside it. Do not create your own plan files, task lists or orchestration scheme: all state lives in Bootstrap and is read and changed only through the `bootstrap` CLI.

## Commands you use

- `bootstrap status` : current mode, workflow, tasks, blocked items, approvals, next actions.
- `bootstrap discover` / `bootstrap inspect` : read-only project discovery and profile.
- `bootstrap plan "objective"` : create the workflow run and task graph for the objective.
- `bootstrap run --workflow` : let Bootstrap execute AI-assisted tasks (analysis, planning, deliverables) through its configured providers.
- `bootstrap task list --status READY` then `bootstrap task start TASK_ID` : claim an implementation task. It prints the mission brief with acceptance criteria and scope.
- Do the work within the brief's scope.
- `bootstrap task submit TASK_ID --result result.json` : submit `{"summary", "criteria":[{"criterion","met","evidence"}], "filesChanged":[], "testsRun":[], "limitations":[]}`. Bootstrap verifies changes against git and runs quality gates. Report honestly; never mark a criterion met without evidence.
- `bootstrap approval request ACTION TARGET --reason "..."` : when a protected operation is needed (commit, push, merge, delete, migrate, deploy, external communication). Then stop and tell the user the approval id. Never try to grant approvals yourself; the hook blocks it and only a human in a separate terminal can.
- `bootstrap report [kind]` : reports with facts, estimates, assumptions and recommendations kept separate.

## Rules

- Protected operations are blocked by the Bootstrap PreToolUse hook unless a matching, unexpired, human approval exists for that exact action and target.
- Do not edit files under `.bootstrap/` directly.
- Commit messages describe the change only. Never mention an agent, model, AI provider or tool.
- If a provider is missing, say so. Do not simulate results.
