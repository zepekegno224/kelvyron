# KELVYRON

A provider-neutral orchestration and governance runtime for AI models, coding agents, software projects, business operations and startup creation.

KELVYRON is the orchestrator. AI providers (Anthropic, OpenAI, Gemini, xAI, Ollama) supply intelligence, agent execution providers (Claude Code, Codex, any configured CLI agent) carry out missions, and every protected action goes through one deterministic Execution Guard backed by human approvals.

Status of every capability, with its verification result, is in [docs/implementation-status.md](docs/implementation-status.md).

## Requirements

- Linux. Agent missions run in a bubblewrap sandbox (Linux only) and the web UI service is a systemd user service. On Windows, use WSL2. On macOS everything except agent missions and the service works. See [Supported systems](docs/installation.md#supported-systems).
- Node.js 20 or newer; Node.js 22.5 or newer for SQLite storage (the default for new projects, file storage otherwise). Node.js 24 is the tested version. No npm dependencies for the runtime.
- Optional: an AI provider (an API key in `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `XAI_API_KEY`, or a local Ollama server with a pulled model).
- Optional: Claude Code (`claude`) or Codex (`codex`) for agent missions.
- Optional: git, for repository features, worktree isolation and the Git Guard.

## Install

```bash
node scripts/install.mjs     # checks, builds the web UI, installs the "kelvyron" command (the former name "bootstrap" still works) and the web UI service
node scripts/install.mjs --check   # diagnose only
```

Details in [docs/installation.md](docs/installation.md).

## Quick start (CLI_FIRST)

```bash
npm link                      # exposes the "kelvyron" command and its former name "bootstrap" (or use: node runtime/cli/index.mjs)
cd my-workspace
kelvyron init                # read-only detection, creates .kelvyron/, registers the project and creates its protected directory under the KELVYRON home
kelvyron discover            # classify the workspace, detect the stack, verify capabilities
kelvyron provider check      # which AI and agent providers actually work here
kelvyron plan "Launch a SaaS for agricultural producers"   # add --agents-decide to let the agents decide this run (one approval, docs/autopilot.md)
kelvyron run --workflow      # executes ready tasks; protected steps wait for approval
kelvyron approval list       # pending human decisions
kelvyron approval grant APPROVAL_ID   # in your own interactive terminal
kelvyron status
kelvyron report startup
kelvyron serve               # local HTTP API and web UI (loopback only; reads by bearer token, decisions by passkey session)
```

`kelvyron init --mode startup` works in an empty directory: STARTUP_MODE does not need a repository.

## Working from Claude Code or Codex (AGENT_FIRST)

```bash
kelvyron install --mode preview --claude-code --codex --git-hooks   # read-only plan
kelvyron approval request install.apply workspace:$PWD --reason "integrations"
kelvyron approval grant APPROVAL_ID                                 # human, interactive
kelvyron install --mode install --claude-code --codex
```

This adds a skill, a PreToolUse guard hook (merged into `.claude/settings.json`), and marked blocks in `CLAUDE.md` and `AGENTS.md`. Existing content is preserved, backed up and recorded in a manifest for uninstall. Inside the agent, the skill directs it to `kelvyron status`, `kelvyron task start`, `kelvyron task submit` and `kelvyron approval request`. Both interaction modes use the same runtime and state.

## Layout

| Path | Contents |
|---|---|
| `runtime/security` | classification, approvals, signed approval store, execution guard, audit log, secret redaction, authority hierarchy |
| `runtime/core` | config, state manager, task and workflow engines, validation and quality gates, delegation, parallelism, recovery and idempotency, context, resources, reporting, orchestrator |
| `runtime/discovery` | read-only discovery, stack detection, classification, capability registry |
| `runtime/agents` | agent registry, lifecycle, typed messaging, 17 agent contracts by domain |
| `runtime/adapters` | AI providers and model registry/selection/AI service, agent providers, git adapter and Git Guard, research sources |
| `company` | Company OS workflows (startup and domain sub-workflows), knowledge store, deliverable store |
| `installer` | inspect, preview, install, repair, uninstall, backups, rollback, migration of pre-release configurations to the current format (`configVersion` "1") |
| `integrations` | Claude Code skill, settings template and guard hook; Codex AGENTS.md and config template |
| `hooks` | optional git hooks (pre-commit, commit-msg, pre-push) |
| `schemas` | JSON Schemas for config, task, agent, workflow, approval, project, provider, manifest |
| `tests` | unit, integration, security, recovery, acceptance; `tests/live` for real-provider tests |

## Tests

```bash
npm test              # 641 tests, no network; security tests need bubblewrap (SKIP otherwise)
npm run test:live     # opt-in live runs: BOOTSTRAP_LIVE_CLAUDE=1, BOOTSTRAP_LIVE_CODEX=1, XAI_API_KEY
```

The automated suite uses a clearly labeled scripted test double for AI responses and a small test agent CLI for agent missions. Real-provider behavior is verified only by the live tests; see the status document for what was actually run.

## Documentation

[Architecture](docs/architecture.md) · [Installation](docs/installation.md) · [Governance](docs/governance.md) · [Security](docs/security.md) · [Agents](docs/agent-reference.md) · [Providers](docs/provider-reference.md) · [Runtime](docs/runtime-reference.md) · [Startup mode](docs/startup-mode.md) · [CLI](docs/cli-reference.md) · [Migration](docs/migration.md) · [Implementation status](docs/implementation-status.md) · [Governance contract](GOVERNANCE.md)

## Editions

This repository is the KELVYRON Community Edition, free software under the GNU AGPL. A commercial edition with additional features is offered by the maintainer under a commercial license: see [docs/editions.md](docs/editions.md).

## Contributing

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first. Contributors sign the [Contributor License Agreement](CLA.md) once, from their first pull request. Be respectful: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately: [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Moussa Traore and the KELVYRON authors ([AUTHORS.md](AUTHORS.md)).

KELVYRON is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE) for the full text.

Running a modified version for others over a network (the web UI) obliges you to offer them its source (AGPL-3.0 section 13): set `repository` in `package.json` to where your modified source is published, and the web UI shows a "Source code" link to it on every page, the sign-in page included.

The KELVYRON name and logos are not covered by this license: see [TRADEMARKS.md](TRADEMARKS.md). Third-party components and their licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
