# Installation

## Supported systems

KELVYRON is built for Linux. Two parts depend on it: agent missions run inside a bubblewrap sandbox
(Linux namespaces), and the web UI runs as a systemd user service.

| System | Works | Does not work |
|---|---|---|
| Linux with systemd | Everything | |
| Linux without systemd | Everything except the service | Start the web UI by hand: `kelvyron serve --no-project` |
| Windows with WSL2 | Everything, inside WSL2, as on Linux | The service, unless systemd is on in WSL2 (`[boot]` `systemd=true` in `/etc/wsl.conf`) |
| macOS | The `kelvyron` command, approvals, reports, the web UI started by hand | Agent missions, the service |
| Windows without WSL2 | Nothing: the installed command is a shell script | Everything |

Without the sandbox an agent mission is refused, never run unprotected (fail closed). Only the global
setting `security.agentSandbox = "disabled-unsafe"` turns the sandbox off; it removes the protection
that keeps agents away from the approval keys, the audit and the rest of your files, and is not
recommended. The installer checks the system first ("0. System"): on macOS it says what will not
work and sets up the rest; on Windows outside WSL2 it stops without installing anything. These
results come from the code paths, not from runs on macOS or Windows.

## Quick installation (recommended)

```bash
git clone https://github.com/zepekegno224/kelvyron.git
cd kelvyron
node scripts/install.mjs
```

Run it in your own terminal (it refuses to run inside an agent session). No root and no sudo. It can
be run again at any time: it is also the update command (after the code changed, run it again; with a
remote repository: `git pull && node scripts/install.mjs`).

| Step | What it does |
|---|---|
| Prerequisites | Checks Node.js, git, that bubblewrap can create a sandbox, Claude Code and Codex (optional). |
| Web UI | Builds `frontend/dist` when it is missing or older than the sources (`npm ci` once, then `npm run build`). |
| Command | Writes two small launchers: `~/.local/bin/kelvyron` and `~/.local/bin/bootstrap` (the former name, kept as an alias). A file it did not write is never replaced (`--force` replaces it and keeps a backup). |
| Global config | Merges `KELVYRON_HOME/config.json` (default `~/.kelvyron`, or `~/.bootstrap` when that one exists): never overwritten, backed up first, left alone if it is not valid JSON. Asks the approval mode: `simple` (passphrase plus passkey, checked by KELVYRON, sets `security.web.allowInProcessDecisions`) or `daemon` (the separate approval identity, see [Security](security.md): the installer offers to run `sudo scripts/install-approver-identity.sh` for you, then asks for the daemon passphrase; after you log out and back in, run it again with `--approver daemon` to switch, then enroll a passkey again, since the daemon keeps its own). Until the daemon is ready it offers simple mode in the meantime, and it always prints whether approvals from the web UI are on. Sets the default agent provider when none is set. |
| Passphrase | Asks for the approver passphrase on your terminal if none is set. |
| Service | Installs the web UI as the systemd user service `kelvyron-web.service` (an existing `bootstrap-web.service` written by the installer is stopped and replaced), without a project of its own (`kelvyron serve --no-project`): it shows every project registered on this machine, each at its own address, and runs the autopilot of each. Add a project with `kelvyron init` in its folder. `--project DIR` serves that folder's project by default instead. Starts at login, restarts on failure, logs with `journalctl --user -u kelvyron-web -f`. A `kelvyron serve` you started by hand on the same port is never stopped: the installer asks you to stop it. |
| Check | Waits for `http://localhost:7878/` to answer, shows whether web approvals are enabled, and opens a passkey enrollment if none is enrolled. |

Other modes: `--check` (diagnose, changes nothing), `--uninstall` (removes the launcher and the
service, keeps projects, `KELVYRON_HOME` and the global config), `--dry-run`. Options: `--yes`,
`--project DIR`, `--port N`, `--approver simple|daemon`, `--no-service`, `--no-build`, `--bin-dir DIR`,
`--force` (replace a launcher or service file this installer did not write, after a backup).
It never edits shell rc files: if `~/.local/bin` is not on your `PATH`, or an old `alias bootstrap=`
is in `~/.bashrc`, it tells you the line to change.

## Environment variables

The variables are named `KELVYRON_*` (for example `KELVYRON_HOME`, the folder of the global
configuration and the protected data, default `~/.kelvyron`, or `~/.bootstrap` for an installation made before the rename). Their former names, `BOOTSTRAP_*`,
are still read: a setting uses `KELVYRON_<NAME>` when it is set and not empty, and `BOOTSTRAP_<NAME>`
otherwise. The markers of an agent session (`KELVYRON_SANDBOX`, `KELVYRON_MISSION_ID` and the
others) restrict the CLI under either name, and the runtime sets them under both names for the
agents it starts.

## Web research (optional)

Without a search provider, research tasks still run: they give a research plan and no finding is marked verified or supported by a source. To let them search the web, choose one search provider in the **global** configuration, `config.json` in `KELVYRON_HOME` (`~/.kelvyron/config.json`, or `~/.bootstrap/config.json` for an installation made before the rename). A project file cannot set these keys and `kelvyron config set` refuses them: they choose where requests go.

Brave Search (simplest):

```json
{ "research": { "searchProvider": "brave" } }
```

Create a key at https://api.search.brave.com (a free plan exists), then either store it from the web interface (Settings, provider keys, confirmed with your passkey; it is kept out of every project and config file) or set `BRAVE_API_KEY` in the environment of the CLI and of the `kelvyron-web` service. The variable wins when both are set.

SearXNG (an instance you run or trust):

```json
{ "research": { "searchProvider": "searxng", "searxngUrl": "http://127.0.0.1:8888" },
  "security": { "allowPrivateResearchHosts": true } }
```

- KELVYRON calls `<searxngUrl>/search?q=...&format=json`: the instance must serve JSON (`search: formats: [html, json]` in its `settings.yml`) and be at the root of its address (a path in `searxngUrl` is not kept).
- Public instances do not work in practice: on 2026-12-18, none of the 37 public instances listed on searx.space with a working search answered a JSON request (rate limits, bot protection, or JSON disabled). Use your own instance, or Brave. With Docker, for example (checked on 2026-12-18 with the `searxng/searxng` image):

  ```sh
  mkdir -p ~/searxng-local
  cat > ~/searxng-local/settings.yml <<EOF
  use_default_settings: true
  server:
    secret_key: "$(openssl rand -hex 32)"
    limiter: false
    image_proxy: false
  search:
    formats: [html, json]
  EOF
  docker run -d --name searxng-kelvyron --restart unless-stopped \
    -p 127.0.0.1:8888:8080 -v ~/searxng-local:/etc/searxng searxng/searxng
  curl -s "http://127.0.0.1:8888/search?q=test&format=json" | head -c 200
  ```

  `127.0.0.1:8888` keeps the instance reachable from this machine only (pick another port if 8888 is taken). The limiter is off because only you use it. Then set `"searxngUrl": "http://127.0.0.1:8888"`. Stop it with `docker stop searxng-kelvyron`, remove it with `docker rm -f searxng-kelvyron`.
- A local address such as `127.0.0.1` is a private address, hence `"allowPrivateResearchHosts": true` above. This also lets research read pages on private addresses of your network (each host still needs its approval); leave it false otherwise.

Then, for both:

- Every host KELVYRON contacts needs an approval, the search host included: `kelvyron approval request research.web host:api.search.brave.com` (or the host of your instance, or of a page to read), granted by you with `kelvyron approval grant ID`; or start the objective with the autonomy mandate (`--agents-decide`, or "Let the agents decide between themselves" on the web): the research tasks of that run then contact the hosts they need without asking, one grant per host and use, bound to the task (docs/objective-delivery.md); or add `research.web` to `security.preAuthorized` in the global file to allow every host everywhere. Hosts that a research task still needs are listed in the task (`webResearch.needsApproval`).
- Check it: `kelvyron research search "node test runner"` lists results; `kelvyron research fetch URL --query "terms"` records a page as a source.
- Restart the web service (`systemctl --user restart kelvyron-web`) so that it reads the new configuration.

## The runtime (manual)

```bash
git clone https://github.com/zepekegno224/kelvyron.git
cd kelvyron
npm test          # optional
npm link          # provides the "kelvyron" command (and "bootstrap", its former name)
cd frontend && npm ci && npm run build   # builds frontend/dist, needed by the web UI (kelvyron serve)
```

The runtime installs no dependencies (the web UI build uses its own, in `frontend/`). Node.js 20 or newer is required; SQLite storage, the default for new projects, needs Node.js 22.5 or newer (older versions use file storage). Node.js 24 is the tested version.

## Into a workspace

`kelvyron init` creates `.kelvyron/` in the workspace (with its own `.gitignore` for locks, logs, missions, backups, checkpoints and worktrees). Whether to commit the rest of `.kelvyron/` is your choice. It also registers the project and creates its protected directory, `<KELVYRON_HOME>/projects/<projectId>/` (state, audit, approvals, missions, backups, install manifest), outside the workspace. Projects created before the rename keep their `.bootstrap/` folder.

Integrations are added with the installer:

| Mode | Effect |
|---|---|
| `--mode inspect` | Read-only: existing instructions, Claude/Codex settings, skills, git hooks, workflows, KELVYRON version. |
| `--mode preview` (default) | Read-only: every planned change with its strategy and conflicts. |
| `--mode install` | Applies the plan. Requires an approval for `install.apply` on `workspace:<absolute path>`; git hooks also need `git.hooks.install`. |
| `--mode repair` | Re-applies missing or damaged KELVYRON blocks. |
| `--mode uninstall` | Removes KELVYRON blocks and files it created and that you have not modified. Requires `install.uninstall`. |

Components: `--claude-code` (skill, settings hook merge, CLAUDE.md block), `--codex` (AGENTS.md block), `--git-hooks` (pre-commit, commit-msg, pre-push), `--all`.

Strategies: `create` (only if the file does not exist), `append-block` (marked block at the end, existing text untouched), `merge-json` (adds one hook entry, everything else preserved; invalid JSON is never touched), `chain-hook` (installs a git hook only where none exists; an existing hook is reported, never replaced). A file this installer wrote and that is unchanged since (same hash as in the protected install manifest) is updated; a file changed since is left alone and reported. A block between the markers written before the rename (`BEGIN BOOTSTRAP ORCHESTRATOR`) is ours too: it is replaced by the current block, or removed on uninstall. Every modified file is backed up first under the project's protected directory (`<KELVYRON_HOME>/projects/<projectId>/backups/install-<time>/`), and `install-manifest.json` there records path, strategy, hash and backup for rollback.

Configurations from before the first release are migrated by a separate command, `kelvyron update` (version detection, plan, then apply with an approval): see [Migration from pre-release configurations](migration.md).

Codex configuration (`~/.codex/config.toml`) is never edited. `integrations/codex/config.template.toml` lists suggested settings to copy if you want them.

If you already have a pre-commit, commit-msg or pre-push hook, chain manually by adding this line to it:

```sh
node /path/to/kelvyron/hooks/orchestrator-guard.mjs pre-push "$@" || exit 1
```
