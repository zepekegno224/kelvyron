# KELVYRON (Bootstrap Orchestrator)

A provider-neutral orchestration and governance runtime for AI models, coding agents, software projects, business operations and startup creation.

Bootstrap is the orchestrator. AI providers (Anthropic, OpenAI, Gemini, xAI, Ollama) supply intelligence, agent execution providers (Claude Code, Codex, any configured CLI agent) carry out missions, and every protected action goes through one deterministic Execution Guard backed by human approvals.

Status of every capability, with its verification result, is in [docs/implementation-status.md](docs/implementation-status.md).

## Requirements

- Linux. Agent missions run in a bubblewrap sandbox (Linux only) and the web UI service is a systemd user service. On Windows, use WSL2. On macOS everything except agent missions and the service works. See [Supported systems](docs/installation.md#supported-systems).
- Node.js 20 or newer. No npm dependencies.
- Optional: an AI provider (an API key in `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `XAI_API_KEY`, or a local Ollama server with a pulled model).
- Optional: Claude Code (`claude`) or Codex (`codex`) for agent missions.
- Optional: git, for repository features, worktree isolation and the Git Guard.

## Install

```bash
node scripts/install.mjs     # checks, builds the web UI, installs the "bootstrap" command (also available as "kelvyron") and the web UI service
node scripts/install.mjs --check   # diagnose only
```

Details in [docs/installation.md](docs/installation.md).

## Quick start (CLI_FIRST)

```bash
npm link                      # exposes the "bootstrap" and "kelvyron" commands (or use: node runtime/cli/index.mjs)
cd my-workspace
bootstrap init                # read-only detection, then creates .bootstrap/ only
bootstrap discover            # classify the workspace, detect the stack, verify capabilities
bootstrap provider check      # which AI and agent providers actually work here
bootstrap plan "Launch a SaaS for agricultural producers"
bootstrap run --workflow      # executes ready tasks; protected steps wait for approval
bootstrap approval list       # pending human decisions
bootstrap approval grant APPROVAL_ID   # in your own interactive terminal
bootstrap status
bootstrap report startup
bootstrap serve               # read-only local HTTP API for the web frontend (127.0.0.1, bearer token)
```

`bootstrap init --mode startup` works in an empty directory: STARTUP_MODE does not need a repository.

## Working from Claude Code or Codex (AGENT_FIRST)

```bash
bootstrap install --mode preview --claude-code --codex --git-hooks   # read-only plan
bootstrap approval request install.apply workspace:$PWD --reason "integrations"
bootstrap approval grant APPROVAL_ID                                 # human, interactive
bootstrap install --mode install --claude-code --codex
```

This adds a skill, a PreToolUse guard hook (merged into `.claude/settings.json`), and marked blocks in `CLAUDE.md` and `AGENTS.md`. Existing content is preserved, backed up and recorded in a manifest for uninstall. Inside the agent, the skill directs it to `bootstrap status`, `bootstrap task start`, `bootstrap task submit` and `bootstrap approval request`. Both interaction modes use the same runtime and state.

## Layout

| Path | Contents |
|---|---|
| `runtime/security` | classification, approvals, signed approval store, execution guard, audit log, secret redaction, authority hierarchy |
| `runtime/core` | config, state manager, task and workflow engines, validation and quality gates, delegation, parallelism, recovery and idempotency, context, resources, reporting, orchestrator |
| `runtime/discovery` | read-only discovery, stack detection, classification, capability registry |
| `runtime/agents` | agent registry, lifecycle, typed messaging, 17 agent contracts by domain |
| `runtime/adapters` | AI providers and model registry/selection/AI service, agent providers, git adapter and Git Guard, research sources |
| `company` | Company OS workflows (startup and domain sub-workflows), knowledge store, deliverable store |
| `installer` | inspect, preview, install, repair, uninstall, backups, rollback, migration of the v2 configuration format to v2.1 |
| `integrations` | Claude Code skill, settings template and guard hook; Codex AGENTS.md and config template |
| `hooks` | optional git hooks (pre-commit, commit-msg, pre-push) |
| `schemas` | JSON Schemas for config, task, agent, workflow, approval, project, provider, manifest |
| `tests` | unit, integration, security, recovery, acceptance; `tests/live` for real-provider tests |

## Tests

```bash
npm test              # 614 tests, no network; security tests need bubblewrap (SKIP otherwise)
npm run test:live     # opt-in live runs: BOOTSTRAP_LIVE_CLAUDE=1, BOOTSTRAP_LIVE_CODEX=1, XAI_API_KEY
```

The automated suite uses a clearly labeled scripted test double for AI responses and a small test agent CLI for agent missions. Real-provider behavior is verified only by the live tests; see the status document for what was actually run.

## Documentation

[Architecture](docs/architecture.md) · [Installation](docs/installation.md) · [Governance](docs/governance.md) · [Security](docs/security.md) · [Agents](docs/agent-reference.md) · [Providers](docs/provider-reference.md) · [Runtime](docs/runtime-reference.md) · [Startup mode](docs/startup-mode.md) · [CLI](docs/cli-reference.md) · [Migration](docs/migration-v2-to-v2.1.md) · [Implementation status](docs/implementation-status.md) · [Publishing](docs/publishing.md)

## Editions

This repository is the KELVYRON Community Edition, free software under the GNU AGPL. A commercial edition with additional features is offered by the maintainer under a commercial license: see [docs/editions.md](docs/editions.md).

## Contributing

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first. Contributors sign the [Contributor License Agreement](CLA.md) once, from their first pull request. Be respectful: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately: [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Moussa Traore and the KELVYRON authors ([AUTHORS.md](AUTHORS.md)).

KELVYRON is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Running a modified version for others over a network (the web UI) obliges you to offer them its source (AGPL-3.0 section 13): set `repository` in `package.json` to where your modified source is published, and the web UI shows a "Source code" link to it on every page, the sign-in page included.

The KELVYRON name and logos are not covered by this license: see [TRADEMARKS.md](TRADEMARKS.md). Third-party components and their licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
