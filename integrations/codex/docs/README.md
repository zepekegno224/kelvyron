# Codex integration

- `AGENTS.md`: instructions appended (in a marked block) to the workspace `AGENTS.md` by `kelvyron install --mode install --codex` (`kelvyron install --codex` alone only previews the change).
- `config.template.toml`: suggested Codex settings. KELVYRON never edits your Codex configuration.
- `adapter/index.mjs`: re-exports the execution adapter (`runtime/adapters/agent-providers/codex.mjs`), which runs `codex exec --json --sandbox workspace-write` missions, parses JSONL events live, reads the final message file, and continues sessions with `codex exec resume`.

Status: tested with a mock CLI in the suite, and run live with codex-cli 0.177.3 and a ChatGPT login (mission, live events, session continuation, Codex's own sandbox nested in KELVYRON's). The cross-provider review workflow, with Codex as reviewer, is tested with mocks only; its earlier live run predates the current sandbox and has not been repeated. Codex has native hooks, but KELVYRON does not inject them; protection relies on the Codex sandbox (`workspace-write`) inside the KELVYRON sandbox, git hooks and post-run verification. The login Codex already has (ChatGPT or API key) is reused; `kelvyron provider show codex` shows the status.
