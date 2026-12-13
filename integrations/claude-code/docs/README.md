# Claude Code integration

- `SKILL.md`: instructions that make Claude Code use the Bootstrap runtime (installed to `.claude/skills/bootstrap-orchestrator/SKILL.md`).
- `hooks/pretooluse-guard.mjs`: PreToolUse hook. Classifies Bash commands (including chained ones) and blocks protected operations without a matching approval, blocks approval grants, and blocks edits to Bootstrap state (JSON and the SQLite `state.db`), audit, governance and the approval key. Exit code 2 blocks the tool call and returns the reason to Claude.
- `settings.template.json`: the hook entry merged into `.claude/settings.json` by the installer.
- `adapter/index.mjs`: re-exports the execution adapter (`runtime/adapters/agent-providers/claude-code.mjs`), which runs `claude -p --output-format stream-json` missions with the same hook injected through `--settings`, parses events live, and continues sessions with `--resume`.

Coverage limits are listed in `docs/security.md`. The hook is tested with recorded tool-call inputs in the suite, and was verified live with claude 2.1.345: a real session's `git push` was denied and the denial audited (`tests/live/claude-code.live.mjs`, opt-in). The login Claude Code already has is reused; `bootstrap provider show claude-code` shows the status.
