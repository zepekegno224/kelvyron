# Provider reference

## AI model providers (`runtime/adapters/ai-providers`)

| Provider | Configured when | Structured output | Streaming | Tools | Usage reporting | Verified |
|---|---|---|---|---|---|---|
| anthropic | `ANTHROPIC_API_KEY` set | forced tool call | SSE | yes | yes | Not run (no key in the test environment) |
| openai | `OPENAI_API_KEY` set | `response_format` json_schema | SSE | yes | yes | Not run |
| gemini | `GEMINI_API_KEY` set | `responseJsonSchema` | SSE | yes | yes | Not run |
| ollama | server reachable (`OLLAMA_HOST` or `providers.ai.ollama.baseUrl`) | `format` schema | NDJSON | model-dependent | yes | Live test with qwen3:8b |

Key variable names can be changed with `providers.ai.<id>.apiKeyEnv`. Base URLs with `baseUrl`.

The Model Registry combines declared models (built-in catalog for Anthropic, plus `providers.ai.<id>.models`) and discovered models (provider model APIs). Unknown values such as context window and price stay null. Cost is estimated only when the provider reports tokens and pricing is configured:

```json
{ "providers": { "ai": { "anthropic": { "models": [ { "id": "claude-sonnet-5-5", "tier": "medium", "pricing": { "inputPerMTok": 3, "outputPerMTok": 15 } } ] } } } }
```

(The numbers above are placeholders; set your actual prices.)

Selection considers complexity tier, tool and structured output needs, context size, locality, cost policy, provider order, availability and `providers.ai.preferredModel`. Escalation goes to a higher tier when output fails validation; fallback goes to other eligible models on provider errors. Retryable errors (rate limit, timeout, unavailable) are retried with backoff. Every attempt is recorded in usage and audit.

Remote calls are EXTERNAL (`ai.invoke.remote` on `provider:<id>`): approve them, or pre-authorize in the global config. Local calls are LOCAL_WRITE.

Adding a provider: implement the `AIProvider` interface (`base.mjs`) and call `registerAIProvider(id, factory)`. The orchestrator core does not change.

## Agent execution providers (`runtime/adapters/agent-providers`)

Claude Code and Codex are agent CLIs, distinct from the Anthropic and OpenAI API providers above. They use the login the CLI already has (claude.ai or Console login, ChatGPT login, or an API key known to the CLI); Bootstrap never needs an API key to drive them.

### Shared contract (`base.mjs`)

Every provider implements `detect()`, `authStatus()`, `capabilities()`, `execute(mission, opts)`, `interactiveCommand(mission)` and `classifyError(raw)`. `capabilities()` declares each of these keys as `{ supported: true, via }` or `{ supported: false, reason }`; nothing unsupported is simulated:

`nonInteractiveExecution`, `interactiveExecution`, `structuredEvents`, `structuredResult`, `sessionTracking`, `sessionContinuation`, `cancellation`, `usageReporting`, `costReporting`, `nativePermissions`, `bootstrapGuardHook`, `readOnlyMode`, `worktreeIsolation`, `authDetection`, `sdk`.

`bootstrap provider show <id>` prints the table for one provider.

| Capability | claude-code | codex |
|---|---|---|
| Non-interactive run | `claude -p --output-format stream-json --verbose` (prompt on stdin) | `codex exec --json -o <file> -` (prompt on stdin) |
| Interactive run | `bootstrap mission interactive TASK --provider claude-code` | same with `--provider codex` |
| Events, parsed live | stream-json: init, assistant text and tool_use, tool_result, rate limit, result | JSONL: thread.started, item.* (command_execution, file_change, agent_message, mcp_tool_call), turn.completed, turn.failed, error |
| Session continuation | `--resume <session_id>` | `codex exec resume <thread_id>` with `-c sandbox_mode=...` |
| Native permissions | `--permission-mode` (default acceptEdits; plan for read-only) | `--sandbox` (default workspace-write; read-only for reviews) |
| Bootstrap guard hook | PreToolUse hook injected with `--settings` (verified live) | not injected; Codex sandbox plus post-run verification |
| Usage | tokens, turns, CLI-reported cost (an estimate on a subscription) | tokens; no cost |
| Authentication check | `claude auth status --json` (only method and plan are kept) | `codex login status` |
| SDK | not used (not installed); the CLI protocol is used | not used (not installed) |

### Selection and fallback

Order of precedence: `task.executionPolicy.provider`, then `providers.agents.assignments.<agentId>`, then `providers.agents.default`, then the first provider in `providers.agents.order` that is installed, logged in and supports every capability in `task.executionPolicy.requiredCapabilities`. A provider chosen by the first three rules is never replaced silently: if it is unusable the task is blocked with the reason. Alternatives are used only when listed in `providers.agents.fallback.<id>`, and each fallback is recorded on the mission (`selection.fellBackFrom`) and in the audit log. Workflow runs can choose providers per step with `inputs.providers = { "<stepKey>": "<providerId>" }`.

Parallelism: at most `resources.maxAgentSessions` agent missions at once and `providers.agents.<id>.maxConcurrent` (default 1) per provider, so a Claude Code mission and a Codex mission can run together when their file scopes do not overlap.

### Governance

- Every mission, continuation and interactive session needs an `agent.execute` approval on `task:<id>`.
- Native modes that disable the CLI's own protections (`bypassPermissions`, `danger-full-access`) are refused unless the global security config sets `allowAgentPermissionBypass`.
- Mission files (`<BOOTSTRAP_HOME>/projects/<id>/missions/<mission>/`: stdout, stderr, events, result) are private (0600, folder 0700) and redacted for secrets. Agents run without a shell, in their own process group, so cancellation and timeouts stop everything they started.
- Only one mission per task can be active. Missions are never retried automatically; a mission is marked `retryable` only for provider-side failures (rate limit, server error) that left no file change. Interrupted missions keep their session id so a human can continue them.
- Read-only missions (reviews) run with the workspace mounted read-only; any change is also detected by the workspace manifest.

### Isolation profile (`isolationProfile()`)

Adapters do not sandbox themselves. They declare, and the shared execution boundary (`runtime/security/execution-boundary.mjs`) applies:

| Field | Meaning | claude-code | codex |
|---|---|---|---|
| `egress` | Hosts reachable through the egress proxy (port 443) | `api.anthropic.com` | `api.openai.com`, `chatgpt.com`, `auth.openai.com` |
| `env` | Host variables passed when set | `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL` | `OPENAI_API_KEY`, `CODEX_API_KEY` |
| `homeEnv` | Config directory inside the private home | `CLAUDE_CONFIG_DIR=.claude` | `CODEX_HOME=.codex` |
| `credentials` | Minimal credential injection | OAuth access token from `.credentials.json` as `CLAUDE_CODE_OAUTH_TOKEN` (no refresh token, refused under 10 minutes of validity) | copy of `auth.json` |
| `sessionState` | Directories kept per task for continuations | `.claude/projects` | `.codex/sessions` |
| `setEnv` | Fixed variables | auto-update, telemetry and non-essential traffic disabled | none |

An unknown capability is treated as unsupported. A provider that cannot run inside the boundary fails closed; there is no automatic fallback to another provider or to an unsandboxed run.

### Errors

`errorClass` on a mission is one of NOT_INSTALLED, AUTH, RATE_LIMIT, BUDGET, TIMEOUT, CANCELLED, PERMISSION_DENIED, INVALID_OUTPUT, AGENT_ERROR, PROVIDER_ERROR, INTERRUPTED, UNKNOWN.

### Cross-provider review (`cross-provider-review` workflow)

Claude Code implements, Codex reviews in read-only mode, and the tech lead's consolidation compares them: criteria the implementer marked met but the reviewer did not, a REQUEST_CHANGES verdict, and high severity findings are conflicts. Conflicts block the consolidation and ask the human owner for a decision; nothing is applied automatically.

### Custom command providers

`providers.agents.custom.<id> = { command, commandArgs, args, versionArgs, capabilities }`: result block on stdout; only declared capabilities are reported as supported.

Missions require the agent to print a `BOOTSTRAP_RESULT_BEGIN ... BOOTSTRAP_RESULT_END` JSON block. Bootstrap compares git status before and after the run, flags unclaimed, out-of-scope and read-only violations, and runs the task's validation.
