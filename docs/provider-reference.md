# Provider reference

## AI model providers (`runtime/adapters/ai-providers`)

| Provider | Configured when | Structured output | Streaming | Tools | Usage reporting | Verified |
|---|---|---|---|---|---|---|
| anthropic | `ANTHROPIC_API_KEY` set, or a key stored from the web UI | JSON outputs (`output_config.format`) on Claude 4.5 and later; forced tool call on older models | SSE | yes | yes | Not run (no key in the test environment) |
| openai | `OPENAI_API_KEY` set, or a stored key | `response_format` json_schema | SSE | yes | yes | Not run |
| gemini | `GEMINI_API_KEY` set, or a stored key | `responseJsonSchema` | SSE | yes | yes | Not run |
| xai | `XAI_API_KEY` set, or a stored key | `response_format` json_schema | SSE | yes | yes (reasoning tokens counted as output) | Fake server tests (`tests/unit/xai-provider.test.mjs`); live test `tests/live/xai.live.mjs` |
| ollama | server reachable (`OLLAMA_HOST` or `providers.ai.ollama.baseUrl`) | `format` schema | NDJSON | model-dependent | yes | Live test with qwen3:8b |

A key provider is configured when its environment variable is set or when a key was stored from the web UI (Providers page, confirmed with a passkey; `hasCredential` in `base.mjs`). The environment variable wins when both exist; a stored key is read only at call time. Key variable names can be changed with `providers.ai.<id>.apiKeyEnv`. Base URLs with `baseUrl`.

anthropic: the recent Claude models (Opus 5.5, Sonnet 5.5, Fable 5.1 and later) answer HTTP 400 to a forced `tool_choice`, so a structured result is asked with JSON outputs (`output_config.format`, type `json_schema`) for Claude 4.5 and later, and with a forced call to an `emit_result` tool for Claude 3, 4.0 and 4.1. JSON outputs accept a subset of JSON Schema: KELVYRON sends the schema with every object closed (`additionalProperties: false`), `oneOf` as `anyOf`, and without the constraints the API does not accept (lengths, bounds, patterns, item counts); the full schema is still checked on every result before it is used. A refusal or a response cut at `max_tokens` is an invalid output, never a partial result.

xai (Grok models, `https://api.x.ai`) uses the OpenAI compatible chat completions API: same request, tool calls and json_schema structured output, so it shares the OpenAI adapter with its own id, key variable and destination (`runtime/adapters/ai-providers/xai.mjs`). Model discovery lists `/v1/models` and leaves out models that do not generate text (image, video, embedding, audio). No xAI model is declared in the catalog: models come from discovery with tier `unknown`, and `providers.ai.preferredModel` or `providers.ai.xai.models` (with `tier` and `pricing`) choose and price them. The live test runs only when `XAI_API_KEY` is set: `XAI_API_KEY=... node --test tests/live/xai.live.mjs` (`KELVYRON_LIVE_XAI_MODEL` picks the model).

The Model Registry combines declared models (built-in catalog for Anthropic, plus `providers.ai.<id>.models`) and discovered models (provider model APIs). Unknown values such as context window and price stay null. Cost is estimated only when the provider reports tokens and pricing is configured:

```json
{ "providers": { "ai": { "anthropic": { "models": [ { "id": "claude-sonnet-5-5", "tier": "medium", "pricing": { "inputPerMTok": 3, "outputPerMTok": 15 } } ] } } } }
```

(The numbers above are placeholders; set your actual prices.)

Selection considers complexity tier, tool and structured output needs, context size, locality, cost policy, provider order, availability and `providers.ai.preferredModel`. Escalation goes to a higher tier when output fails validation; fallback goes to other eligible models on provider errors. Retryable errors (rate limit, timeout, unavailable) are retried with backoff. Every attempt is recorded in usage and audit.

Remote calls are EXTERNAL (`ai.invoke.remote` on `provider:<id>`): approve them, or pre-authorize in the global config. Local calls are LOCAL_WRITE.

Adding a provider: implement the `AIProvider` interface (`base.mjs`) and call `registerAIProvider(id, factory)`. The orchestrator core does not change.

### Visible task runs

Every run of an AI-executor task creates an execution record (`<project>/executions`, `runtime/core/execution/execution-tracker.mjs`): the executor chosen and why, the attempt being made (provider, model, attempt number out of the upper bound `maxAttempts`, role primary, escalation or fallback, start time), and every finished attempt with its outcome (`succeeded`, `invalid-output`, `failed`, `cancelled`), duration, error class and a short redacted error. Each change is audited (`task.execution.started`, `task.execution.selected`, `task.execution.attempt`, `task.execution.cancelled`, `task.execution.finished`), which feeds the web UI's live events. `AIService.invoke` reports attempts through its `onAttempt` option and checks its abort signal before each model and each retry; backoff waits are abortable, and the HTTP providers pass the signal to `fetch`. A cancelled run returns the task to READY (within its retry budget) and is audited as `task.cancelled_run`. Read it with `GET /executions`, `GET /executions/{id}` or the task detail (docs/frontend-api-contract.md).

### Analysis and planning on an agent subscription (`providers.ai.useAgentsForAnalysis`)

Tasks of type analysis, planning, review, document and deliverable normally go to the AI provider layer, which needs an API key or a local model. Users with only a Claude Code or ChatGPT (Codex) subscription can have these tasks run as a read-only sandbox mission on the agent CLI instead:

| Value | Behaviour |
|---|---|
| `auto` (default) | An AI provider with an API key (anthropic, openai, gemini, xai) is configured: it runs the task as before. Otherwise an installed, authenticated agent provider that supports `readOnlyMode` runs it as a read-only mission. If none is usable, the AI provider layer runs it, which uses a local model (Ollama) only when one is configured and serving. |
| `always` | Always a read-only agent mission. When no agent provider is usable the task is blocked with the reason; it is never sent to an AI provider instead. |
| `never` | Always the AI provider layer, which then needs an API key or a local model. |

Research tasks are included: their web sources are gathered first, whatever runs them (only from hosts the guard allows, when a search provider is configured), and the mission gets them in its context like the AI path; without sources it gives a research plan and no sourced finding. The agent provider is chosen with the usual rules (see "Selection and fallback" below), plus the `readOnlyMode` capability.

Every task of a run gets a scope note (`SCOPE:` in the prompt of the AI call and of the agent mission, `Orchestrator.scopeOf`): the run's objective at the end of the task's objective is context only, the task produces only its own deliverable, and the other tasks of the run and what they produce are listed, those it depends on marked as done with their result in the context. Without it, three tasks of one run delivered three copies of the same plan. Models are also told not to repeat in `content` the lists KELVYRON adds to the document (findings, assumptions, recommendations, open questions, research plan), and a list already written as a section of the content is not added again. Every AI call and every agent mission prompt carries the writing rule of `runtime/core/util/writing.mjs`: no em dash in any text.

The mission reuses the read-only mission path: workspace mounted read-only, Claude Code in `plan` permission mode, Codex with `--sandbox read-only`, the same sandbox boundary, guard hook and workspace manifest. The prompt asks for an analysis (no file change) and for the result block to hold the same JSON as the AI path (`summary`, `content`, `claims`, `sources`, `confidence`, `openQuestions`, `risks`), which is validated against the same schema and evidence rules. A missing or invalid result is asked once more in a new mission told what was refused (audited `analysis.answer.refused`), when the `agent.execute` approval of the task still has a use (a grant derived from the plan approval or the mandate has 5; a one-use approval does not allow it); a second refusal fails the task with errorClass `INVALID_OUTPUT`. A file change, a timeout or an agent error fails it at once, without asking again. The deliverable is saved as for an AI run, noted "via <provider> (read-only mission <id>)".

The same rule chooses who answers the deliberation of "Let the agents decide" (the critic, and the author revising a plan): a read-only mission of type `judgement` when no AI provider has an API key, on another agent provider than the author's when there is a choice (docs/objective-delivery.md, "Who the critic is").

Governance does not change: the mission needs its `agent.execute` approval on `task:<id>` (the first run asks for it and blocks the task, exactly like an agent task), counts against `resources.maxAgentSessions` and the per-provider concurrency, and every guard rule applies. The executor, the provider and the reason are recorded on the task (`provider.selectionReason`), on the execution record, in the audit (`task.executor.selected`) and shown in the web UI. Settable from the web UI provider settings (`providers.ai.useAgentsForAnalysis`, passkey step-up) or the config file:

```json
{ "providers": { "ai": { "useAgentsForAnalysis": "auto" } } }
```

## Cost: models, effort and cost policy

Every task has a complexity, `low`, `medium` or `high`, from its type: planning, breakdown and implementation are `high`; document is `low`; the other types are `medium`. A task's `executionPolicy.modelRequirements.complexity` (from its workflow step) overrides it. The complexity chooses three things, all set in the global config or the web UI provider settings (passkey step-up); the config of an untrusted project cannot set them.

Model of an AI call (direct API). Selection picks the cheapest available model of the tier that matches the complexity. `providers.ai.costPolicy` moves that target:

| `costPolicy` | low task | medium task | high task |
|---|---|---|---|
| `cheapest` | low tier | low tier | medium tier |
| `balanced` (default) | low tier | medium tier | high tier |
| `best` | medium tier | high tier | high tier |

Escalation to a stronger model when an output fails validation is unchanged, so `cheapest` still has the stronger models to fall back on. `providers.ai.preferredModel` still comes first when it is eligible.

Effort of an AI call. `providers.ai.<id>.efforts.<complexity>`, else `providers.ai.<id>.effort`; unset, nothing is sent and the API default applies. Anthropic receives it as `output_config.effort` (`low`, `medium`, `high`, `xhigh`, `max`; check that your model accepts the level you set), OpenAI as `reasoning_effort` (`minimal`, `low`, `medium`, `high`; reasoning models only). Other AI providers have no effort setting: setting one is an error.

Model and effort of an agent mission (Claude Code, Codex). `providers.agents.<id>.models.<complexity>`, else `providers.agents.<id>.model`, else the model of the mission's role: `providers.agents.<id>.roles.<role>`, else the built-in model of the role. Roles: `plan` (planning and task list), `review` (reviews and the critic of a run), `code` (a change), `write` (research, document, deliverable), `brainstorm` (an analysis). Built-in for Claude Code: `opus` for plan and review, `sonnet` for code and write, `haiku` for brainstorm (aliases that follow the latest model of each family); `roles: false` turns them off. No built-in for Codex, whose models depend on the account: without a setting it gets the top-level `model` of the person's `config.toml`. The mission records its `role` and `modelSource` (`setting`, `role`, `role-default`); `providers.agents.<id>.efforts.<complexity>`, else `providers.agents.<id>.effort`. Unset, the CLI uses its own default. Claude Code receives `--model` and `--effort` (`low`, `medium`, `high`, `xhigh`, `max`); Codex receives `-m` and `-c model_reasoning_effort="..."` (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`), also when a session is continued. A continued mission keeps the complexity of the mission it continues. Model names start with a letter or digit and contain only letters, digits and `. _ : / @ [ ] -` (at most 100 characters), so they can never be read as a command-line option.

A wrong value (an effort the provider does not accept, an invalid model name, an unknown cost policy) is an error, never ignored: an AI call fails with VALIDATION, a mission fails before it runs with errorClass `NOT_CONFIGURED`. The mission record, the `mission.started` audit event and the usage record name the complexity, model and effort used; an AI call's `provider.call` audit event names the effort.

```json
{ "providers": {
  "ai": { "costPolicy": "cheapest", "anthropic": { "efforts": { "low": "low", "high": "high" } } },
  "agents": { "claude-code": { "models": { "low": "haiku", "medium": "sonnet", "high": "opus" }, "efforts": { "low": "low", "high": "xhigh" }, "maxBudgetUsd": 2 } }
} }
```

Budgets still apply on top: `providers.agents.<id>.maxBudgetUsd` per mission, `resources.budgetUsd` per project and `autopilot.budgetUsd` per autopilot run.

## Agent execution providers (`runtime/adapters/agent-providers`)

Claude Code and Codex are agent CLIs, distinct from the Anthropic and OpenAI API providers above. They use the login the CLI already has (claude.ai or Console login, ChatGPT login, or an API key known to the CLI); KELVYRON never needs an API key to drive them.

### Shared contract (`base.mjs`)

Every provider implements `detect()`, `authStatus()`, `capabilities()`, `execute(mission, opts)`, `interactiveCommand(mission)` and `classifyError(raw)`. `capabilities()` declares each of these keys as `{ supported: true, via }` or `{ supported: false, reason }`; nothing unsupported is simulated:

`nonInteractiveExecution`, `interactiveExecution`, `structuredEvents`, `structuredResult`, `sessionTracking`, `sessionContinuation`, `cancellation`, `usageReporting`, `costReporting`, `nativePermissions`, `kelvyronGuardHook`, `readOnlyMode`, `worktreeIsolation`, `authDetection`, `sdk`.

`kelvyron provider show <id>` prints the table for one provider.

| Capability | claude-code | codex |
|---|---|---|
| Non-interactive run | `claude -p --output-format stream-json --verbose` (prompt on stdin) | `codex exec --json -o <file> -` (prompt on stdin) |
| Interactive run | `kelvyron mission interactive TASK --provider claude-code` | same with `--provider codex` |
| Events, parsed live | stream-json: init, assistant text and tool_use, tool_result, rate limit, result | JSONL: thread.started, item.* (command_execution, file_change, agent_message, mcp_tool_call), turn.completed, turn.failed, error |
| Session continuation | `--resume <session_id>` | `codex exec resume <thread_id>` with `-c sandbox_mode=...` |
| Native permissions | `--permission-mode` (default acceptEdits; plan for read-only) | `--sandbox` (default workspace-write; read-only for reviews) |
| KELVYRON guard hook | PreToolUse hook injected with `--settings` (verified live) | not injected; Codex sandbox plus post-run verification |
| Usage | tokens, turns, CLI-reported cost (an estimate on a subscription) | tokens; no cost |
| Authentication check | `claude auth status --json` (only method and plan are kept) | `codex login status` |
| SDK | not used (not installed); the CLI protocol is used | not used (not installed) |

### Selection and fallback

Order of precedence: `task.executionPolicy.provider`, then `providers.agents.assignments.<agentId>`, then `providers.agents.default`, then the first provider in `providers.agents.order` that is installed, logged in and supports every capability in `task.executionPolicy.requiredCapabilities`. A provider chosen by the first three rules is never replaced silently: if it is unusable the task is blocked with the reason. Alternatives are used only when listed in `providers.agents.fallback.<id>`, and each fallback is recorded on the mission (`selection.fellBackFrom`) and in the audit log. Workflow runs can choose providers per step with `inputs.providers = { "<stepKey>": "<providerId>" }`.

Relay of a read-only mission. When the provider of a read-only analysis or of a critic's judgement fails on its side (a model refused for the account, the connection, a quota, the login: errorClass AUTH, RATE_LIMIT, TIMEOUT, UNAVAILABLE, PROVIDER_ERROR, NETWORK, NOT_INSTALLED, AGENT_ERROR or UNKNOWN), the mission is handed once, at once, to another usable provider that runs read-only missions (audited `mission.provider.relay`; the task result names `relayedFrom`). A mission that reached its time limit (`TIMED_OUT`) is relayed like one that failed. A provider chosen by a person (the task, the agent assignment, the project default) is replaced only by the fallbacks configured for it; when the provider that failed was picked by KELVYRON instead (a critic other than the author), the chosen one stands in for it. Not relayed: a refused answer (asked again instead), a file change, a sandbox or approval refusal, a budget. A critic relayed to the provider that wrote the work keeps the review model of its role, and its entry says so (`sameProviderAsAuthor`). A mission that may change files is not relayed; the autopilot retries those (docs/autopilot.md).

Parallelism: at most `resources.maxAgentSessions` agent missions at once and `providers.agents.<id>.maxConcurrent` (default 1) per provider, so a Claude Code mission and a Codex mission can run together when their file scopes do not overlap.

### Governance

- Every mission, continuation and interactive session needs an `agent.execute` approval on `task:<id>`.
- Native modes that disable the CLI's own protections (`bypassPermissions`, `danger-full-access`) are refused unless the global security config sets `allowAgentPermissionBypass`.
- Mission files (`<KELVYRON_HOME>/projects/<id>/missions/<mission>/`: stdout, stderr, events, result) are private (0600, folder 0700) and redacted for secrets. Agents run without a shell, in their own process group, so cancellation and timeouts stop everything they started.
- Only one mission per task can be active. A mission is marked `retryable` only for passing failures (rate limit, server error, network lost) that left no file change. Interrupted, stopped and timed out missions keep their session id and the list of what they changed: a person can continue them (`kelvyron mission continue`), the autopilot continues those of its tasks (docs/autopilot.md), and the continued mission answers for the earlier changes too.
- Read-only missions (reviews) run with the workspace mounted read-only; any change is also detected by the workspace manifest.

### Isolation profile (`isolationProfile()`)

Adapters do not sandbox themselves. They declare, and the shared execution boundary (`runtime/security/execution-boundary.mjs`) applies:

| Field | Meaning | claude-code | codex |
|---|---|---|---|
| `egress` | Hosts reachable through the egress proxy (port 443) | `api.anthropic.com`, `platform.claude.com` (checked by an interactive session when it starts) | `api.openai.com`, `chatgpt.com`, `auth.openai.com` |
| `env` | Host variables passed when set | `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL` | `OPENAI_API_KEY`, `CODEX_API_KEY` |
| `homeEnv` | Config directory inside the private home | `CLAUDE_CONFIG_DIR=.claude` | `CODEX_HOME=.codex` |
| `credentials` | Minimal credential injection | OAuth access token from `.credentials.json` as `CLAUDE_CODE_OAUTH_TOKEN` (no refresh token, refused under 10 minutes of validity) | minimal copy of `auth.json`: the refresh token is emptied, the access token (or an API key in the file) must be present and the access token valid for at least 10 minutes |
| `sessionState` | Directories kept per task for continuations | `.claude/projects` | `.codex/sessions` |
| `setEnv` | Fixed variables | auto-update, telemetry and non-essential traffic disabled | none |

An unknown capability is treated as unsupported. A provider that cannot run inside the boundary fails closed; there is no automatic fallback to another provider or to an unsandboxed run.

### Errors

`errorClass` on a mission is one of NOT_INSTALLED, AUTH, RATE_LIMIT, BUDGET, TIMEOUT, CANCELLED, PERMISSION_DENIED, INVALID_OUTPUT, AGENT_ERROR, PROVIDER_ERROR, NETWORK, INTERRUPTED, UNKNOWN. `NETWORK` is a provider that could not be reached (the egress proxy could not connect, or the agent reports a lost connection).

### Criteria of a review

A `code-review` mission is asked for one entry per acceptance criterion of its task, in order, with its number (`n`) and its text copied. An entry is matched by its text, else by its number, else by its position when there are as many entries as criteria. A review that still leaves criteria unassessed is asked once more, told which ones, when its `agent.execute` approval has a use left (audited `review.answer.refused`); the second answer is kept when it assesses more. A criterion nobody assessed fails the review.

A review whose answer cannot be read, because it has no result block or one that is not valid JSON ("unreadable result block (not valid JSON)"), is asked once more in a new mission, told which of the two, when its `agent.execute` approval has a use left (audited `review.answer.refused`). A review is asked again only once: after an unreadable answer, the criteria are not asked for again. A mission that writes files is not asked again this way.

"met" is true when the reviewer checked the criterion and it holds, false when it checked it and it does not, and null when it could not check it (it runs read-only). The result of the review task records that answer as it is: "met" is never true for a criterion the reviewer found unmet. A criterion reported false does not fail the review: finding a defect is its work, the validation lists it under `foundNotMet`, and the verdict and the acceptance of the delivered work decide what follows. The verdict and the findings of a review are shown with its task (web UI and `task show`); a `REQUEST_CHANGES` verdict is also said on the page of the objective, at its acceptance and once delivered, since it does not block by itself. A criterion reported null leaves the validation of the task undecided (UNKNOWN): under an autonomy mandate the critic settles it, accepting only when the tests KELVYRON ran or what the reviewer did check already show it; otherwise the task waits for `kelvyron task review`. In the `cross-provider-review` workflow it counts as not assessed.

### Cross-provider review (`cross-provider-review` workflow)

Claude Code implements, Codex reviews in read-only mode, and the tech lead's consolidation compares them: criteria the implementer marked met but the reviewer did not, a REQUEST_CHANGES verdict, and high severity findings are conflicts. Conflicts block the consolidation and ask the human owner for a decision; nothing is applied automatically.

### Custom command providers

`providers.agents.custom.<id> = { command, commandArgs, args, versionArgs, capabilities }`: result block on stdout; only declared capabilities are reported as supported.

Missions require the agent to print a `KELVYRON_RESULT_BEGIN ... KELVYRON_RESULT_END` JSON block. KELVYRON compares git status before and after the run, flags unclaimed, out-of-scope and read-only violations, and runs the task's validation. Nothing the agent writes outside the block is kept: what a task asks to write down (command outputs, values, a table) goes in `"report"` (Markdown), which the tasks that depend on it, the critic of the delivered work, `kelvyron task show` and the page of the task read (the dependents and the critic get its first 8000 characters at most).
