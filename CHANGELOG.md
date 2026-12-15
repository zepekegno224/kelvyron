# Changelog

The version numbering restarts at 0.1.0 for the first public release. Earlier internal versions (2.0 and 2.1, the "v2.1" of older documents and audit records) were never published; the configuration format is now numbered 1 (`configVersion` "1"); files that still carry its former name "2.1" are read as is and never rewritten for it.

## Unreleased

- Added: cost tuning by task complexity (docs/provider-reference.md, "Cost: models, effort and cost policy"). Agent missions can use a model and an effort per complexity (`providers.agents.<id>.models.<complexity>` and `.efforts.<complexity>`, passed to Claude Code as `--model` and `--effort` and to Codex as `-m` and `model_reasoning_effort`); direct API calls can use an effort per complexity (`providers.ai.<id>.efforts.<complexity>`, Anthropic `output_config.effort`, OpenAI `reasoning_effort`); `providers.ai.costPolicy` (`cheapest`, `balanced`, `best`) moves the model tier chosen for a task one tier down or up. Implementation tasks are `high`, the other agent task types `medium`. All are editable in the web UI provider settings; a wrong value is an error, never ignored. Without these settings nothing changes.
- Fixed: `kelvyron knowledge add` recorded the entry as VERIFIED whenever the command ran outside a Claude Code session, so a Codex session, or any session that cleared the `CLAUDECODE` variable, could add verified company knowledge without the approver passphrase. Added entries are now UNVERIFIED whoever adds them, an entry whose text changes becomes UNVERIFIED again, and VERIFIED comes only from `kelvyron knowledge verify` (approver passphrase) or a decision taken through an approval (a workflow gate).
- Fixed: the author recorded in the audit and history by `approval request`, `research search`, `research fetch`, `mission continue` and task commands named "human" or "cli" for a Codex session; it now names the Claude Code, Codex or other agent session from every agent-session marker (a label only, never an authorization).

## 0.1.0 (2026-12-14)

First public release of the KELVYRON Community Edition, under the GNU AGPL, version 3 or later.

- Orchestration and governance runtime: Execution Guard with human approvals, agent missions in a bubblewrap sandbox with controlled egress, Git Guard, audit log, budgets and usage.
- AI providers: Anthropic, OpenAI, Gemini, xAI (Grok), Ollama. Agent providers: Claude Code, Codex.
- Web UI: passkey sign-in, approvals, tasks and missions, agent questions, several projects, usage of every project, session expiry leading to sign-in.
- Environment variables `KELVYRON_*` (`KELVYRON_HOME` and the others); the former names `BOOTSTRAP_*` are still read, and an agent session is recognized under either name.
- Folders `~/.kelvyron` and `.kelvyron/` for new installations and new projects; an existing `~/.bootstrap` and the `.bootstrap/` of an existing project keep being used, and every protection covers both names (docs/security.md, "Folder names").
- The web UI service is `kelvyron-web.service`: the installer stops and replaces the `bootstrap-web.service` it wrote before. Files it installed before the rename (launchers, the service, managed blocks, git hooks, the skill) are recognized and updated when unchanged since; files changed since are left alone and reported.
- Separate approver identity: a new installation is `kelvyron-approver` (group `kelvyron-approval`, daemon `kelvyron-approverd.service`); one installed before the rename keeps its `bootstrap-approver` names, account and key, and the runtime, the installer and the scripts use whichever is installed (both present is refused by the scripts unless `--names` says which one).
- CLI `kelvyron`; `bootstrap`, its former name, is the same command. Messages, help and documentation name `kelvyron`; the guard recognizes both names.
