# Codex integration

- `AGENTS.md`: instructions appended (in a marked block) to the workspace `AGENTS.md` by `kelvyron install --codex`.
- `config.template.toml`: suggested Codex settings. KELVYRON never edits your Codex configuration.
- `adapter/index.mjs`: re-exports the execution adapter (`runtime/adapters/agent-providers/codex.mjs`), which runs `codex exec --json --sandbox workspace-write` missions, parses JSONL events live, reads the final message file, and continues sessions with `codex exec resume`.

Status: tested with a mock CLI in the suite, and run live with codex-cli 0.153.4 (mission, events, continuation, and as reviewer in the cross-provider workflow). Codex has native hooks, but KELVYRON does not inject them; protection relies on the Codex sandbox, git hooks and post-run verification. The login Codex already has (ChatGPT or API key) is reused; `kelvyron provider show codex` shows the status.
