# Installation

## Supported systems

KELVYRON is built for Linux. Two parts depend on it: agent missions run inside a bubblewrap sandbox
(Linux namespaces), and the web UI runs as a systemd user service.

| System | Works | Does not work |
|---|---|---|
| Linux with systemd | Everything | |
| Linux without systemd | Everything except the service | Start the web UI by hand: `bootstrap serve --no-project` |
| Windows with WSL2 | Everything, inside WSL2, as on Linux | The service, unless systemd is on in WSL2 (`[boot]` `systemd=true` in `/etc/wsl.conf`) |
| macOS | The `bootstrap` command, approvals, reports, the web UI started by hand | Agent missions, the service |
| Windows without WSL2 | Nothing: the installed command is a shell script | Everything |

Without the sandbox an agent mission is refused, never run unprotected (fail closed). Only the global
setting `security.agentSandbox = "disabled-unsafe"` turns the sandbox off; it removes the protection
that keeps agents away from the approval keys, the audit and the rest of your files, and is not
recommended. The installer checks the system first ("0. System"): on macOS it says what will not
work and sets up the rest; on Windows outside WSL2 it stops without installing anything. These
results come from the code paths, not from runs on macOS or Windows.

## Quick installation (recommended)

```bash
git clone <this repository> bootstrap-orchestrator
cd bootstrap-orchestrator
node scripts/install.mjs
```

Run it in your own terminal (it refuses to run inside an agent session). No root and no sudo. It can
be run again at any time: it is also the update command (after the code changed, run it again; with a
remote repository: `git pull && node scripts/install.mjs`).

| Step | What it does |
|---|---|
| Prerequisites | Checks Node.js, git, that bubblewrap can create a sandbox, Claude Code and Codex (optional). |
| Web UI | Builds `frontend/dist` when it is missing or older than the sources (`npm ci` once, then `npm run build`). |
| Command | Writes a small launcher `~/.local/bin/bootstrap`. A file it did not write is never replaced (`--force` keeps a backup). |
| Global config | Merges `BOOTSTRAP_HOME/config.json` (default `~/.bootstrap`): never overwritten, backed up first, left alone if it is not valid JSON. Asks the approval mode: `simple` (passphrase plus passkey, checked by Bootstrap, sets `security.web.allowInProcessDecisions`) or `daemon` (the separate approval identity, see [Security](security.md): the installer offers to run `sudo scripts/install-approver-identity.sh` for you, then asks for the daemon passphrase; after you log out and back in, run it again with `--approver daemon` to switch, then enroll a passkey again, since the daemon keeps its own). Until the daemon is ready it offers simple mode in the meantime, and it always prints whether approvals from the web UI are on. Sets the default agent provider when none is set. |
| Passphrase | Asks for the approver passphrase on your terminal if none is set. |
| Service | Installs the web UI as the systemd user service `bootstrap-web.service`, without a project of its own (`bootstrap serve --no-project`): it shows every project registered on this machine, each at its own address, and runs the autopilot of each. Add a project with `bootstrap init` in its folder. `--project DIR` serves that folder's project by default instead. Starts at login, restarts on failure, logs with `journalctl --user -u bootstrap-web -f`. A `bootstrap serve` you started by hand on the same port is never stopped: the installer asks you to stop it. |
| Check | Waits for `http://localhost:7878/` to answer, shows whether web approvals are enabled, and opens a passkey enrollment if none is enrolled. |

Other modes: `--check` (diagnose, changes nothing), `--uninstall` (removes the launcher and the
service, keeps projects, `BOOTSTRAP_HOME` and the global config), `--dry-run`. Options: `--yes`,
`--project DIR`, `--port N`, `--approver simple|daemon`, `--no-service`, `--no-build`, `--bin-dir DIR`.
It never edits shell rc files: if `~/.local/bin` is not on your `PATH`, or an old `alias bootstrap=`
is in `~/.bashrc`, it tells you the line to change.

## The runtime (manual)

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
