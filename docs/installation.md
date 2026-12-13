# Installation

## The runtime

```bash
git clone <this repository> bootstrap-orchestrator
cd bootstrap-orchestrator
npm test          # optional
npm link          # provides the "bootstrap" command
```

No dependencies are installed. Node.js 20+ is required.

## Into a workspace

`bootstrap init` only creates `.bootstrap/` (with its own `.gitignore` for locks, logs, missions, backups, checkpoints and worktrees). Whether to commit the rest of `.bootstrap/` is your choice.

Integrations are added with the installer:

| Mode | Effect |
|---|---|
| `--mode inspect` | Read-only: existing instructions, Claude/Codex settings, skills, git hooks, workflows, Bootstrap version. |
| `--mode preview` (default) | Read-only: every planned change with its strategy and conflicts. |
| `--mode install` | Applies the plan. Requires an approval for `install.apply` on `workspace:<absolute path>`; git hooks also need `git.hooks.install`. |
| `--mode repair` | Re-applies missing or damaged Bootstrap blocks. |
| `--mode uninstall` | Removes Bootstrap blocks and files it created and that you have not modified. Requires `install.uninstall`. |
| `bootstrap update` | Version detection and migration (see migration doc). |

Components: `--claude-code` (skill, settings hook merge, CLAUDE.md block), `--codex` (AGENTS.md block), `--git-hooks` (pre-commit, commit-msg, pre-push), `--all`.

Strategies: `create` (only if the file does not exist), `append-block` (marked block at the end, existing text untouched), `merge-json` (adds one hook entry, everything else preserved; invalid JSON is never touched), `chain-hook` (installs a git hook only where none exists; an existing hook is reported, never replaced). Every modified file is backed up under `.bootstrap/backups/install-<time>/`, and `.bootstrap/install-manifest.json` records path, strategy, hash and backup for rollback.

Codex configuration (`~/.codex/config.toml`) is never edited. `integrations/codex/config.template.toml` lists suggested settings to copy if you want them.

If you already have a pre-commit, commit-msg or pre-push hook, chain manually by adding this line to it:

```sh
node /path/to/bootstrap-orchestrator/hooks/orchestrator-guard.mjs pre-push "$@" || exit 1
```
