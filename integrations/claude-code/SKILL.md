---
name: kelvyron
description: Use the KELVYRON runtime to inspect, plan, track and govern work in this workspace (software, business or startup). Use when the user asks to use KELVYRON, plan or track work through it, run its workflows, or check approvals.
---

# KELVYRON (AGENT_FIRST)

KELVYRON is the orchestration and governance system for this workspace. You are an executor inside it. Do not create your own plan files, task lists or orchestration scheme: all state lives in KELVYRON and is read and changed only through the `kelvyron` CLI.

## Commands you use

- `kelvyron status` : current mode, workflow, tasks, blocked items, approvals, next actions.
- `kelvyron discover` / `kelvyron inspect` : read-only project discovery and profile.
- `kelvyron plan "objective"` : create the workflow run and task graph for the objective.
- `kelvyron run --workflow` : let KELVYRON execute AI-assisted tasks (analysis, planning, deliverables) through its configured providers.
- `kelvyron task list --status READY` then `kelvyron task start TASK_ID` : claim an implementation task. It prints the mission brief with acceptance criteria and scope.
- Do the work within the brief's scope.
- `kelvyron task submit TASK_ID --result result.json` : submit `{"summary", "criteria":[{"criterion","met","evidence"}], "filesChanged":[], "testsRun":[], "limitations":[]}`; add `"report"` with any text the task asks you to write down (outputs, values): nothing outside this file is kept. KELVYRON verifies changes against git and runs quality gates. Report honestly; never mark a criterion met without evidence.
- `kelvyron approval request ACTION TARGET --reason "..."` : when a protected operation is needed (commit, push, merge, delete, migrate, deploy, external communication). Then stop and tell the user the approval id. Never try to grant approvals yourself; the hook blocks it and only a human can (in a separate terminal or the web UI).
- `kelvyron report [kind]` : reports with facts, estimates, assumptions and recommendations kept separate.

## Rules

- Protected operations are blocked by the KELVYRON PreToolUse hook unless a matching, unexpired, human approval exists for that exact action and target.
- Do not edit files under `.kelvyron/` directly.
- Commit messages describe the change only. Never mention an agent, model, AI provider or tool.
- If a provider is missing, say so. Do not simulate results.
