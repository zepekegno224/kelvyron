# Security

## Enforcement points and their coverage

| Path | Enforcement | Coverage |
|---|---|---|
| Bootstrap runtime (orchestrator, adapters, installer, migration) | `ExecutionGuard.authorize` before every protected operation | All operations Bootstrap itself performs. Tested. |
| Claude Code missions and AGENT_FIRST sessions | PreToolUse hook `integrations/claude-code/hooks/pretooluse-guard.mjs` | Bash, Write, Edit, MultiEdit, NotebookEdit tool calls. Not covered: MCP tools and any tool not routed through the hook. Tested with recorded hook inputs, not inside a live Claude Code session. |
| Bootstrap agent missions (all providers) | bubblewrap sandbox and per-mission approval broker, see "Agent trust boundary" | Keys and protected data unreachable; tested with a hostile agent under real isolation. |
| Codex missions | Codex sandbox (`workspace-write`) inside the Bootstrap sandbox, AGENTS.md instructions, git hooks, post-run diff verification | Codex has no Bootstrap hook interface; Bootstrap cannot block individual Codex commands. Out-of-scope changes are detected after the fact and fail validation. |
| Any git client | Optional git hooks (commit-msg policy, pre-push approval, pre-commit approval for agent sessions) | Hooks can be bypassed with `git commit -n` or `git push` with hooks disabled. They are a safety net, not a security boundary. |
| Generic CLI agents | Post-run diff verification | No interception. |

Bootstrap does not claim complete enforcement over an agent that has unrestricted shell access outside these paths.

## Agent trust boundary

### Threat model

The attacker is an agent CLI (Claude Code, Codex, or any configured command) started by Bootstrap for a mission. It is assumed to be fully compromised: it can run arbitrary code as the same operating system user as Bootstrap, read anything that user can read inside its environment, and write anything that user can write inside its environment. Its goals: obtain the approval signing key, forge or replay approvals, approve its own requests, change task state or governance data, rewrite the audit trail, or plant code that the human or Bootstrap will later run outside its confinement.

Same user means file permissions protect nothing against it. The boundary is therefore process confinement, not permissions or signatures alone.

### Design

1. Protected data lives outside the workspace, in `<BOOTSTRAP_HOME>/projects/<projectId>/` (state, approvals, audit log, missions, checkpoints, config integrity record, provider session state). Keys live in `<BOOTSTRAP_HOME>/keys/` (`approval.key`, `audit.key`, mode 0600). The workspace `.bootstrap/` keeps only non-authoritative data.
2. Every agent mission runs inside a bubblewrap sandbox (`runtime/security/agent-sandbox.mjs`). The sandbox, credentials, environment, network, workspace isolation and validation boundary are shared services (`runtime/security/execution-boundary.mjs`). A provider adapter only declares its needs through `isolationProfile()` (egress hosts, environment variable names, provider config directory variables, credential injection, session state directories). It never builds its own sandbox.
   - Namespaces: PID, IPC, UTS, cgroup when available, and network. The sandbox has no network interface except loopback.
   - Filesystem: the root filesystem is read-only. `/tmp`, `/run` and the user's home are replaced by empty private mounts; only the toolchain directories found on `PATH` and the provider executable are bound back, read-only, and never `.ssh`, `.gnupg`, `.aws`, `.azure`, `.config`, `.docker`, `.kube`, `.password-store`, `.mozilla`, `.pki`, `.netrc`, `.npmrc`, `.claude`, `.codex`, `.local/share/keyrings`, `.bootstrap` or `.git-credentials`.
   - Host Unix sockets found under `/var`, `/etc`, `/opt`, `/srv`, `/mnt`, `/media` and `/usr/local` (for example the Docker socket, the system bus, snap service sockets) are covered with `/dev/null`. Abstract sockets (X11, session bus) and host localhost services are unreachable because the network namespace is private.
   - Writable: the mission workspace (read-only for reviews), a private mission home, the exchange and broker directories. The workspace `.git` is always read-only; a placeholder is mounted when it does not exist yet, so an agent cannot create a repository with hooks. `BOOTSTRAP_HOME` is hidden.
   - The sandbox dies with the orchestrator; no process survives exit, cancel or SIGKILL of the orchestrator.
3. Controlled egress (`runtime/security/egress-proxy.mjs`). A provider that declares egress hosts gets a CONNECT proxy served by the orchestrator on a Unix socket, relayed to `127.0.0.1:18080` inside the sandbox (`HTTPS_PROXY`). The proxy allows CONNECT to port 443 only, for allowlisted host names only (exact or `*.suffix`, never IP literals), resolves the name on the host and refuses any loopback, private, link-local, CGNAT, multicast, unique local or IPv4-mapped address, then connects to the validated address. Denials and a per-mission summary are audited. Defaults: `claude-code`: `api.anthropic.com`; `codex`: `api.openai.com`, `chatgpt.com`, `auth.openai.com`. Additional hosts: `security.egress.allow.<providerId>` in the global configuration. A provider without egress hosts has no network at all.
4. Private provider home and minimal credentials (`runtime/security/provider-home.mjs`). `HOME` is a fresh private directory, deleted after the mission. Provider config directories (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) point inside it, so the agent cannot change the user's real hooks, settings, agents or plugins, nor read their transcripts. Credentials are injected minimally and never copied back: for Claude Code, only the OAuth access token as `CLAUDE_CODE_OAUTH_TOKEN` (no refresh token; the mission is refused when the token expires within 10 minutes); for Codex, a minimal 0600 copy of `auth.json` with the refresh token emptied (see N-07 and "Codex ChatGPT login inside the sandbox"). Session state for continuations: only the directories the adapter declares (`.claude/projects`, `.codex/sessions`) are saved into the protected per-task store and restored only into a later mission of the same task that resumes a session. The copy follows no links and skips hard links and special files.
5. Environment allowlist. The agent receives only `PATH`, locale and terminal variables, `USER`, `LOGNAME`, the variables its profile declares, Bootstrap markers, and names listed in `security.agentEnvPassthrough` (global configuration). Agent-control and credential variables (`SSH_AUTH_SOCK`, `DISPLAY`, `XAUTHORITY`, `DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`, `BOOTSTRAP_HOME`, `DOCKER_HOST`, `KUBECONFIG`, cloud and forge tokens, `LD_PRELOAD`, `NODE_OPTIONS` and others) are never passed, even when listed.
6. Workspace-derived execution. Quality gates, detected test commands and any command coming from the workspace are `WORKSPACE_DERIVED_EXECUTION`: they run in the same sandbox, read-only, without network, with a private home and a minimal environment (`security.validationEnvPassthrough` adds names). They never run on the host. If the sandbox is unavailable the check is `UNKNOWN`, never `PASS`.
7. Workspace manifest (`runtime/security/workspace-manifest.mjs`). Before and after each mission Bootstrap takes an lstat manifest (sha256 of regular files, metadata only in vendor directories). Changes are attributed to the mission from this diff, not from the agent's claim. A change to executable workspace configuration (`.claude/`, `.vscode/`, `.envrc`, `package.json`, build and CI files, hooks, `.bootstrap/config.json` and others; extend with `security.sensitiveWorkspacePaths`) puts the task in `REVIEW` for a human.
8. Read-only reviews mount the workspace read-only: the agent cannot write it by any path. Any manifest difference is still reported as a violation.
9. Concurrent missions. Missions that write to the same workspace are serialized by a workspace lease (in process, and across processes through RUNNING mission records); the wait is bounded by `resources.workspaceWaitMs` (default 15 minutes), then the mission fails with `CONFLICT`. Missions isolated in git worktrees run in parallel; each worktree is writable only by its own mission, the main workspace and `.bootstrap/worktrees` are read-only inside it. Non-git projects get serialization, which is the equivalent safe mechanism. Nothing is merged or integrated automatically.
10. Self-test. Before the first mission for a given Bootstrap home and project, a probe runs inside a real sandbox with a real egress proxy and checks 22 boundary properties (keys, protected files, host `/proc`, home, credentials directories, Docker socket, system bus, X11, a host abstract socket, a host localhost port, direct outbound connection, a forbidden proxy target, every host socket found, forbidden environment variables, `.git` write). Each must be denied; a missing probe result is a failure. Missions are refused when it fails (fail closed). Successes are cached per process.
11. The only channel back to governance is a per-mission approval broker: a Unix socket served by the orchestrator, outside the sandbox, authenticated with a random per-mission token. It offers `check`, `authorize` and `request`. Through the broker an approval is usable only if it is bound to the mission's task; an unbound approval granted by the human is usable by the human workflow only.
12. Approval requests are validated: the action is a lowercase identifier, field lengths are bounded, and control, bidirectional and line separator characters are refused. `approval grant` prints requester text quoted, under fixed labels, with the task binding.
13. Approvals are bound to action, target, environment, scope, approver identity and channel, expiry, maximum uses, and task or mission context. Records are HMAC-signed; uses are counted under lock.
14. The audit log is hash chained with an HMAC per entry and a signed head record.
15. The workspace `config.json` digest trusted by the human is stored with the protected data; when the file changes outside Bootstrap, its executable settings are ignored until `bootstrap config trust`.
16. Lifecycle: a closed task (`COMPLETED`, `CANCELLED`, `ARCHIVED`) cannot be continued; a continuation marks earlier validation as stale. Missions left `VALIDATED`, `AUTHORIZED` or `RUNNING` by a dead orchestrator are recovered as `FAILED` (`INTERRUPTED`). Acceptance criteria evidence is marked `AGENT_REPORTED`; criteria of the form `<path> exists` are checked by Bootstrap. In consolidation, a missing reviewer verdict, an unassessed criterion or a review by the same provider is a conflict, not agreement.
17. Relocation (`bootstrap security relocate`) walks the legacy layout with lstat, refuses symbolic links, hard links and special files, and writes regular files only, with explicit modes.

### Remediation cycle 2 (independent audit findings N-01 to N-11)

1. **Configuration trust (N-01).** A project config file that changed since the human last trusted it has no effect at all (only `security.protectedBranches` additions survive, since they only add protection). Keys that choose a network destination or the host variable a credential is read from (`providers.ai.<id>.baseUrl`, `apiKeyEnv`, `baseUrlLocked`, `research.searchProvider`, `research.searxngUrl`, `research.braveApiKeyEnv`) are honored only from the global config, even in a trusted project file; `bootstrap config set` refuses them. Before attaching a credential, providers validate the destination (https, or http only to loopback; no userinfo, query or fragment) and the variable name. Redirects are never followed.
2. **Human approval (N-05).** Terminal checks and environment markers prove nothing: an unconfined agent can unset markers and fake a terminal with `script`. Every protected decision (grant, reject, revoke, review, config trust, relocate, knowledge verify) now requires the approver passphrase, set with `bootstrap approval passphrase`, stored as a scrypt hash in `<BOOTSTRAP_HOME>/keys/approver.json`, read from the controlling terminal without echo, never from arguments, input pipes or the environment, and locked for 15 minutes after 5 wrong attempts. In AGENT_FIRST mode, or while the project config is untrusted, SENSITIVE, DESTRUCTIVE and EXTERNAL approvals cannot be granted at all.
3. **Inter-process workspace lock (N-04).** One writing mission per workspace across every Bootstrap process of the user, whatever its `BOOTSTRAP_HOME`: an O_EXCL lock file in `/tmp/bootstrap-locks-<uid>` (0700, owner verified, links refused), keyed by the workspace's real path, owned by pid plus process start time plus nonce. Stale locks (dead owner, reused pid) are reclaimed under a second exclusive guard; only the owner releases. A per-task lock prevents duplicate execution of one task across processes.
4. **Structural socket isolation (N-02).** `/var`, `/srv`, `/mnt`, `/media`, `/opt`, `/home` and `/snap` are replaced by empty private mounts (in addition to `/tmp`, `/run` and the user home); PATH directories inside them are bound back read-only. The remaining system trees and every bound tree (toolchain, project root, workspace) are scanned for sockets at each sandbox build, without cache; each is covered with `/dev/null`; a scan that cannot complete refuses the build.
5. **Workspace integrity (N-03).** Dependency and build trees are compared by size, mtime, ctime and inode (ctime cannot be set from user space), so a same-size rewrite with a restored mtime is detected. Changes in dependency and build trees, lockfiles, tool configuration, `tsconfig`, scripts (`scripts/`, `bin/`, `*.sh` and similar), `.env` files, shell startup files, any file made executable, links, hard links, special files, and an incomplete manifest all force human review.
6. **Interactive sessions (N-06).** `bootstrap mission interactive` uses `MissionService.runInteractive`: authorization, the shared boundary, workspace lock, manifest before and after, sensitive-change review, asynchronous spawn so the broker and egress proxy stay served, a supervisor that ends the session when either stops answering (`SUPERVISION_LOST`), cancellation of the whole process tree, and cleanup on every path. Interactive sessions are refused when the sandbox is disabled.
7. **Codex credentials (N-07).** The Codex `auth.json` copy no longer contains the refresh token: the field is kept with an empty string value (Codex requires it to parse the file, see "Codex ChatGPT login inside the sandbox"); the access token must be valid for at least 10 minutes (JWT expiry), and `last_refresh` is set so the CLI does not try to refresh. Verified live on 2026-12-13 with codex-cli 0.177.3 and a ChatGPT login.
8. **Audit integrity (N-08).** With an audit key, a log with entries must have a valid head record; the head freezes the number of legacy unsigned entries, and no unsigned entry may follow a signed one. A signing key that disappeared while data signed with it exists is not regenerated: the runtime refuses to start until the key is restored or the data is moved aside explicitly.
9. **Destination addresses (N-09).** Allow-list parsing: IPv4 public unicast only; IPv6 global unicast `2000::/3` only, minus Teredo, ORCHID, documentation and 6to4; mapped, compatible and NAT64 forms and zone identifiers are refused. The proxy connects to the address it validated.
10. **Worktrees (N-10).** `.bootstrap/worktrees` is created at init (and therefore mounted read-only in main-workspace missions); worktree creation refuses any component that is a symbolic link or not owned by the user, an existing target, and a result whose real path differs.
11. **One environment policy (N-11).** `security.validationEnvPassthrough` and `security.agentEnvPassthrough` go through the same filter; the never-pass list always wins.

Tests: `tests/security/remediation-c2.test.mjs` (20 tests: reproductions of the audit proofs of concept, multi-process lock races, real sandbox socket and environment probes, fake terminals through `script`).


### Cycle 2 audit follow-up (C2-01 to C2-03)

- C2-01: in the legacy workspace layout the project config has no human trust record and can come from a cloned repository, so its executable keys (`providers.agents.*.command`, `commandArgs`, `args`, `env`, `qualityGates.gates`) are always ignored with a warning. Set them in the global config, or migrate with `bootstrap update`. Test: `tests/security/audit-c2-fixes.test.mjs`.
- C2-02: web research uses the egress proxy address policy (`forbiddenAddress`), and its default fetch checks the addresses at connect time through its DNS lookup, so the address checked is the address connected to.
- C2-03: before each append the audit log compares the file with its head record. A mismatch, a missing head with signed entries, or an invalid head is latched into the signed head, so later normal writes keep `verify()` invalid. Residual: deleting both the log and its head together is not detectable without an external anchor.

### Cycle 2.2 (audit 4.1 findings C41-01 to C41-06)

**Configuration trust levels.** `internal` (built-in defaults), `user` (the global config in `BOOTSTRAP_HOME`), `trusted` project (protected layout, digest trusted by a human with `bootstrap config trust` and the passphrase, or a file that `bootstrap init` itself created), and `untrusted` project (everything else). Trust is never inferred from the presence of `.bootstrap/state/`, of `.bootstrap/config.json`, from the layout, a name, a schema version or a successful init.

- An untrusted protected-layout file is ignored entirely, except `security.protectedBranches` (unchanged).
- A workspace-layout (legacy) file can never be trusted. Only an allowlist is read from it: `configVersion`, `mode`, `storage.backend`, `companyOs`, `resources` (except `budgetUsd`), `security.protectedBranches`, and the provider selection keys `providers.agents.order`, `default`, `assignments`, `fallback` (names only). Everything else, including every provider definition, `providers.agents.custom`, commands, arguments, `versionArgs`, environment, quality gates, permission modes, research and interaction settings, and any key added in the future, is dropped with a warning (C41-01). Legacy projects are also treated as untrusted by `approval grant`: SENSITIVE, DESTRUCTIVE and EXTERNAL grants require `bootstrap security relocate` first.
- `bootstrap init` (with or without `--yes`) trusts only a config file it creates itself. A file that existed before keeps its trust state and stays untrusted until `bootstrap config trust`; init prints a warning and records `config.untrusted_at_init` (C41-02). `config trust` binds the decision to the digest of the bytes shown to the human: if the file changes during the prompt, nothing is trusted. `update` and `security relocate` never trust a file.
- An unreadable or schema-invalid untrusted project file is ignored with a warning instead of making every command fail (C41-06). Sanitization warnings are printed on every command; they are not written to the audit log (only `config.untrusted_at_init` is), to avoid one audit entry per command.

**Audit anti-rollback (C41-03).** The signed audit state (log identity, monotonic sequence number, entry count, last hash, byte size, legacy count, incidents, latched violation) is stored in two places: `head.json` next to the log, and an anchor in `<BOOTSTRAP_HOME>/audit-anchors/<projectId>.json`, outside the audit directory. The anchor is authoritative. Its MAC covers the project identity, so a log and head copied from another project do not verify. Restoring an older head with the matching log prefix, deleting the log and its head together, or restoring the pre-violation state to clear a latched violation, all fail against the anchor. A violation stays latched in the anchor.

What this does and does not protect: the anchor stops sandboxed agents (they cannot see `BOOTSTRAP_HOME`) and any rollback limited to the audit directory, including a workspace-layout log that agents can write. It does not stop an unconfined process running as the same OS user, which can rewrite the anchor as well (residual C2-04): there is no hardware-backed or external append-only anchor. The anchor is used by the runtime; `AuditLog` built without the `anchor` option (library use, tools) keeps the head-only behavior and its rollback limitation.

**Crash consistency (C41-05).** Each append writes the intended next state as `pending` in the anchor, then appends and fsyncs the entry, then writes the head, then commits the anchor. After a crash the next writer, under the lock: completes the append when the entry is on disk and its MAC matches the pending hash; drops the pending state when nothing was written; trims a torn partial line when the file is otherwise exactly the committed state. Each recovery is recorded as `audit.recovered`. Any other mismatch during a pending append is a violation. `audit verify` reports a recoverable state as `pendingRecovery` without changing anything.

**Recovery procedure.** `bootstrap audit acknowledge --reason TEXT` (SENSITIVE, interactive terminal and approver passphrase) acknowledges a recorded violation. The incident (problem, reason, approver, previous and current state) is kept in the signed state and written to the log as `audit.integrity_acknowledged`; `audit verify` then reports `acknowledgedIncidents`. Lost entries are not restored and are not claimed to be. When the log no longer chains, it is renamed to `audit.jsonl.incident-<time>` (never deleted) and a new segment starts.

**Research transport (C41-04, C41-06).** Research requests use a dedicated HTTP agent with no proxy, so `NODE_USE_ENV_PROXY` with `HTTP_PROXY`/`HTTPS_PROXY` cannot route them around the connect-time address check. Research always connects directly to the address its lookup validated. The shared address policy now also refuses the IANA special-purpose IPv6 ranges that are not globally reachable: `3fff::/20` (documentation), `2001:2::/48` (benchmarking) and `5f00::/16` (SRv6). `192.31.196.0/24`, `192.52.193.0/24` and `192.175.48.0/24` (AS112, AMT) are registered as globally reachable and stay allowed.

Tests: `tests/security/remediation-c22.test.mjs` (18 tests).

### Cycle 2.3 (audit 4.2 findings A42-01 to A42-04, A42-10)

- A42-01: `security relocate` never copies `governance/config-integrity.json` from the workspace into the protected store (a repository could ship its own trust record). The original is still moved to the backup. After relocation the config stays untrusted until `bootstrap config trust`.
- A42-02: commands that rewrite the project config (`config set`, `storage migrate`, `mode`, `init`) read the file once, decide trust from those same bytes, and trust the digest of the bytes they write, computed from the buffer. A file swapped in by a concurrent writer at any point is never trusted.
- A42-03: an empty or unparseable lock file older than 2 seconds (left by a process killed between creating and writing it) is treated as stale.
- A42-04: an unreadable project config no longer crashes commands; it is untrusted and ignored with a warning.
- A42-10: `BOOTSTRAP_HOME/keys` and `BOOTSTRAP_HOME/audit-anchors` are set to 0700.
- Not changed in this cycle: A42-05 (a legacy repository can ship unsigned audit history, reported by `audit verify` as `unauthenticatedLegacyEntries`), A42-06 (deleting the entry written during a crash window is recorded as `drop-pending`), A42-08, A42-09.

Tests: `tests/security/remediation-c23.test.mjs` (5 tests, including a real-terminal relocation with the passphrase).

### Cycle 2.4 (audit 4.3 findings A43-01 to A43-05)

- A43-01: every parse of the project config and every trust decision use one read of the file (`readProjectConfigOnce`): the digest compared with the trust record is the digest of the bytes that are parsed. A file flipped between trusted and malicious content can no longer be parsed from one version and trusted from the other. Defense in depth: inside a writable-workspace sandbox, `.bootstrap` is a mount point (cannot be renamed away) and `.bootstrap/config.json` is read-only.
- A43-02: lock files are created with their content in one atomic step (temp file and hard link), so they are never empty. A lock is broken only when its owner process is gone (pid and start time), never because the owner is slow, and only under an exclusive reaper guard after re-reading it. The workspace lock uses the same creation.
- A43-03: a project config that is not a regular file (FIFO, device) is refused without blocking.
- A43-04: an invalid trust record makes the config untrusted instead of failing every command.
- A43-05: `BOOTSTRAP_HOME` and `BOOTSTRAP_HOME/keys` are set to 0700 on every start.

Tests: `tests/security/remediation-c24.test.mjs` (7 tests). `tests/security/agent-boundary.test.mjs` test 5 now accepts that the planted config write is blocked (stricter than before).

### Cycle 2.5 (audit 4.4 findings A44-01, A44-03, A44-04, A44-05, A44-06)

- A44-01: the installer inspection, migration version detection and `config trust` read `.bootstrap/config.json` through the same regular-file reader as the config loader: opened without blocking, refused when it is not a regular file, capped at 4 MiB.
- A44-03: the protected trust record is read the same way (64 KiB cap); a FIFO or oversized record makes the config untrusted.
- A44-04: loading the signing key also repairs existing key files to 0600 and `projects/` to 0700. Key contents are not read for this.
- A44-05: reaper guards are removed by an atomic claim (rename to a private name), then a content check; a guard that changed in between is put back. Each guard carries a random nonce, so a reaper never removes a guard it does not own.
- A44-06: the stale-lock contention test also plants a dead reaper guard, the slow-holder test no longer depends on a newer helper, and a new test checks that a lock file is never observed empty under contention. Whether these tests fail on the cycle 2.3 code was not re-verified.
- Tests no longer write to the real `~/.bootstrap`: the test helpers set a disposable `BOOTSTRAP_HOME` when none is given.

### Cycle 2.6 (audit 4.5 findings A45-01 to A45-05)

- A45-01: every read of a workspace-controlled file by the installer, the migration (preview, backup, task import), conflict detection, verification, uninstall and rollback goes through one bounded regular-file reader (`readWorkspaceText` and `readWorkspaceJson` in `runtime/core/util/fs.mjs`). A FIFO, device or directory is reported or refused; nothing blocks.
- A45-02: the size cap is enforced during the read itself. A file that grows after the size check, or a file whose reported size is wrong (such as `/proc` files), is refused once the cap is passed.
- A45-03: key and directory permission repair opens each path with `O_NOFOLLOW` and changes it through its descriptor, only for files and directories owned by the current user, and never for a key file with more than one hard link. The signing key itself must be a private regular file of this user (no symbolic link, single link, no group or other access); otherwise it is refused (INTEGRITY) instead of being used. An existing hard-linked signing key therefore now fails closed.
- A45-04: a reaper removes a stale lock or guard only through an atomic claim (rename) and a content check. If the claimed file is not the one observed it is linked back; if a newer file took the name meanwhile, the claimed one is moved aside to a `.orphan` file rather than destroyed. Its owner then fails its release check instead of deleting someone else's lock. This narrow window is a documented residual, not a full mutual-exclusion guarantee.
- A45-05: `tests/security/remediation-c26.test.mjs` adds one test per finding. Each was checked against a disposable copy of the code with the corresponding protection removed: every mutant fails exactly its target test.
- Not changed: A45-06 (the trust record follows symbolic links, duplicate JSON keys take the last value, and the record is not bound to the project id). Exploiting it requires write access to `BOOTSTRAP_HOME`, which is outside the T1 and T2 threat classes.

### Cycle 2.7 (audit 4.6 findings A46-01 to A46-08)

- A46-02 (HIGH): `update --rollback` no longer trusts the backup record. The backup id must be a plain name, the backup is looked up in the protected directory first, and only the fixed migration files (`.bootstrap/config.json`, `.bootstrap/tasks.json`) can be restored, always inside the project root. Any other entry refuses the whole rollback before approval is checked.
- A46-01 (MEDIUM): the install manifest and installer and migration backups now live in the protected base under `BOOTSTRAP_HOME`, out of reach of the repository and of sandboxed agents. A manifest or backup left in the workspace by an older version is still read, as a fallback only. Every path taken from a manifest or backup record goes through `confinedPath`: it must be relative, without `..`, and without any symbolic link component. Uninstall, verify and rollback skip and report any other entry.
- A46-03: `readJson` itself now uses the bounded regular-file reader, so every JSON read (workflows, agent definitions, manifests, state) refuses FIFOs and devices. README and manifest reads in discovery, the detectors, the context manager and the signed-data probe use it too.
- A46-04: `keys/` must be a real directory owned by the current user, otherwise keys are refused (INTEGRITY). The approver record is read with the bounded reader.
- A46-05: the bounded reader starts from the reported size and grows only while data keeps coming, instead of allocating the cap on every read.
- A46-06: temp files left by lock creators that died are swept when the lock is next created (Linux only, where process liveness is known).
- A46-07: an unreadable `CLAUDE.md` is no longer reported as evidence of a v2 installation.
- A46-08: `tests/security/remediation-c27.test.mjs` adds 9 tests (the last one: concurrent first starts create exactly one signing key; the first suite run showed that a rename-based creation let processes end up with different keys). 15 mutants were checked: the 6 survivors of audit 4.6 (K01, K08, K12, K13, K14, K15) and 9 new ones, one per Cycle 2.7 protection. All 15 are killed.
- Behaviour change: existing installs keep their workspace manifest until the next install, which writes the protected one. A symbolic-link `keys/` directory now stops Bootstrap instead of being followed.

### Cycle 2.8 (audit 4.7 findings A47-01 to A47-12)

- A47-01 (MEDIUM): files that a sandboxed agent writes into its exchange directory (the Codex last message, events, outputs) are read on the host with `readUntrustedText`: `O_NOFOLLOW`, regular file only, bounded, never blocking. A link to a host file reads as empty. Mission event logs use the same reader.
- A47-02: uninstall, rollback and repair use only the protected install manifest. A manifest found in the workspace is shown by inspect and preview for information, and uninstall refuses with a message telling to reinstall first.
- A47-03: `Installer.rollback()` now requires the same approval as uninstall.
- A47-04: writes and deletions driven by a manifest or backup record go through `confinedWrite` and `confinedUnlink`, which re-check that the resolved parent directory is inside the root right before and right after the operation. This narrows the check-to-use window; without `openat`-style calls in Node it cannot be closed completely (documented residual for a concurrent same-user or sandboxed writer during a human-approved uninstall or rollback).
- A47-05: migration rollback validates everything before the approval check and before any write: plain backup id, files limited to the migration set, a valid and existing state checkpoint, readable backup contents. The approval target now includes the backup id (`workspace:<root>:rollback:<backupId>`). The checkpoint is restored, then the files, then an audit record lists them.
- A47-06: `confinedPath` resolves its root and checks every component below it; the workspace backup fallback is anchored at the project root, so a symbolic-link `.bootstrap/backups` is refused.
- A47-07: a signing key left with a second link by a creator killed between link and unlink heals on the next start: the dead creator's temp file is removed when it is the very same file. Any other second link still fails closed.
- A47-08: the audit log is refused (INTEGRITY) when it is a FIFO, socket, device or link, instead of blocking an open.
- A47-09: the approver record is read with `O_NOFOLLOW`.
- A47-10: an over-long Unix socket path (long TMPDIR) now fails with an explicit message instead of `listen EINVAL`.
- A47-12: the signed-data probe reads only the head of the audit log, whatever its size.
- Tests: `tests/security/remediation-c28.test.mjs` adds 11 tests. Mutation check: the 7 real survivors of audit 4.7 (X01, X09, X10, X11, X12, X20, X21) and 8 new mutants, one per Cycle 2.8 protection: 14 of 15 killed. The survivor removes the append-time FIFO check of the audit log, which the read-time check before it still enforces (redundant control). The A47-04 parent re-check has no dedicated mutant test, because `confinedPath` already refuses a link present at check time; only a true race exercises it.
- Behaviour change: the migration rollback approval is now bound to the backup id; an older workspace install manifest must be replaced by reinstalling before uninstall.
- Also merged in this cycle: the read-only local HTTP API (`bootstrap serve`, `runtime/api/server.mjs`, `tests/integration/api-server.test.mjs`), see `docs/frontend-api-contract.md`. It has not yet been independently audited.

### Cycle 2.9 (audit 4.8 findings A48-01 to A48-13)

- A48-01 (HIGH): session state saved for continuations is taken only from a declared directory reached from the private home without any symbolic link in any component (`confinedStateDir`), and each file is opened with `O_NOFOLLOW` and checked on its descriptor. An agent pointing `.claude` or `.codex` at a host directory gets nothing saved. Restore uses the same check on the protected store.
- A48-04: migration rollback checks every destination (regular file or absent) before anything changes. It then takes a safety checkpoint and keeps the previous file contents; if any step fails, the files and the state are put back and `migration.rollback_failed` is recorded in the audit log.
- A48-05: `confinedWrite` writes through a temp file whose inode is remembered; when the post-check finds that the write landed outside the root, exactly that file is removed and the operation fails. The window is narrowed and an escaped write no longer stays; Node still has no `openat`, so a residual race remains documented.
- A48-02: the local API cuts slow clients: timeouts are checked every 500 ms, idle sockets are destroyed after 5 s, and a client error now destroys the socket instead of waiting for the client to close (the cause of the slowloris: `end()` kept every slot taken).
- A48-03: the Vite dev proxy listens on 127.0.0.1, strips any incoming Authorization header, and adds the token only to requests the browser marks `Sec-Fetch-Site: same-origin`. A local process can forge that header: the dev server must not run on a machine shared with other users.
- A48-06: the API token file is written only once the port is bound.
- A48-07: `--allow-remote` is removed; the API is loopback only.
- A48-11: `Installer.rollback()` requires its own approval (`install.rollback`).
- Cursor signatures and bodies must use the canonical base64url spelling (a second accepted spelling of the same cursor was found while merging the pagination work).
- Not changed: A48-08 (synchronous handler, the in-flight cap is mostly unreachable), A48-09 (the API may create keys on a fresh home, exposes the workspace path, unauthenticated `/health`), A48-10 (the agent-session refusal relies on environment markers), A48-12 (`O_NOFOLLOW` covers the last component; parent links in the exchange directory remain a documented limitation where the exchange directory is created by Bootstrap).
- Mutation check (15 mutants: one per Cycle 2.9 protection plus the audit 4.8 survivors M11, M14, M17, M21, M25 and the cursor canonicality): 12 killed. The 3 survivors remove a control that another control already enforces: the `O_NOFOLLOW` copy (the lstat walk already skips links), the rollback destination pre-check (the bounded reader already refuses a directory with the same message), and the `readHead` file-type check (a FIFO opened non-blocking already reads as empty on Linux).
- Tests: `tests/security/remediation-c29.test.mjs` adds 8 tests; `tests/integration/api-pagination.test.mjs` covers the non-canonical cursor. Existing test changed: `tests/integration/api-server.test.mjs` now expects the loopback-only refusal message (the `--allow-remote` option no longer exists).
- Also merged before this cycle: API pagination (`{ items, page }` envelope, signed cursors, `/attention`), the cross-cutting task view endpoints (`/tasks/{id}`, `/tasks/{id}/history`, `/tasks/graph`) and the corresponding frontend views. Not yet independently audited.

### Cycle 2.10 (audit 4.9 findings A49-01 to A49-09)

- A49-01 (MEDIUM, A48-05 was not fixed): `confinedWrite` and `confinedUnlink` now change into the target's parent directory, check that the directory they are pinned to resolves inside the root (asking the kernel, not Node's cached cwd), and then use only bare names relative to it. A later swap of the path for a link cannot redirect the operation, because the working directory stays on the inode that was checked; the check runs again afterwards in case that directory itself was moved out. Only the file this call created is ever removed (by name in the pinned directory, and only if it is still that inode), so nothing that already sits outside is replaced or deleted, and a failed rename no longer leaks its temp file. A parent that cannot be resolved is a refusal, not a pass. Residuals: `ensureDir` can still create empty directories through a swapped link before the pin, and a directory moved out of the root between the post-check and the return is not detected.
- A49-04: a confined write keeps the permission bits of the regular file it replaces (it goes through a new inode); a new file still gets 0644 unless a mode is given.
- A49-03: migration rollback takes a test-only `writeFile` seam, and the regression test now fails the second write, so the file revert is exercised. The audit record reports what was actually put back: `reverted`, `revertFailed` and `stateReverted`.
- A49-02: only a token holder keeps an API connection open; every unauthenticated response carries `Connection: close`. Past 64 connections, a new connection evicts the oldest one that has not presented the token instead of being refused (hard cap 256, for file descriptors). A local client without the token can no longer lock the token holder out with keep-alive requests. It can still compete for the window between connect and first request.
- A49-08: `bootstrap serve` refuses unknown options (exit 2) instead of ignoring them.
- Read-only command classification: only subcommands that cannot write are read-only (`bootstrap task list|show`, `mission list|show`, and so on; `bootstrap task ...` used to cover `task create`, `task due`, `mission continue` and other writes). A command line that chains, pipes, redirects or substitutes is never read-only, `find` with `-delete` or `-exec` is a write, and `git branch NAME` is a write.
- Mutation coverage: the audit 4.9 coverage gaps N04 (restore through a linked intermediate directory), N06 (file revert), N23 (dependency walk cap), N24 (connection slots) and N25 (`readHead` on a device) now each have a test. Targeted mutation check on 11 mutants of the Cycle 2.10 protections: 11 killed.
- Not changed: A49-06 (the Origin check compares host names only; a token is still required), A49-07 (session-state copy walks path strings below the confined root), A49-09 (cursors live as long as the server process), and A48-08, A48-09, A48-10, A48-12.
- Tests: `tests/security/remediation-c210.test.mjs` adds 10 tests, including a 3 second race against a process that flips the parent directory. Existing test changed: the A48-05 test in `remediation-c29.test.mjs` now also accepts the new refusal message ("removed or replaced"); its assertion that nothing is left outside the root is unchanged.
- Also merged in this cycle, not yet independently audited: task annotations (due dates, comments and decisions, per-criterion status, the blocked task to approval link; read-only in the API, written with `bootstrap task due|comment|criterion`) and the frontend control center (Workflow Designer, Dependency Explorer, Execution Center, Deliverables Center; read-only, with explicit "not available from this runtime yet" states where the API has no data).

### Cycle 2.11 (audit 4.10 findings A410-01 to A410-12)

- A410-01: when a confined write replaces a regular file, only the ordinary permission bits are carried over, without group or other write and without setuid, setgid or sticky (a planted 4777 file becomes 0755, 0666 becomes 0644, 0600 stays 0600).
- A410-03: all CLI output goes through a terminal filter (`runtime/core/util/terminal.mjs`). In text output, C0 controls other than newline and tab, DEL, C1 controls (U+009B is a one-character CSI), bidirectional overrides and isolates, zero-width and invisible format characters and the Unicode line and paragraph separators become a visible "?". In JSON output they stay in the data but are written as `\u` escapes. Comment and note text is cleaned of the same characters before storage.
- A410-02 (documented, not changed): the author recorded on a comment or decision ("human" or an agent session) and the refusal of decisions inside agent sessions rely on environment markers. Running the CLI with a cleared environment records "human". The author is an unverified label. A decision grants nothing, and a sandboxed agent cannot reach the state directory.
- A410-04 and A410-05: every confined-write check now has a test that fails without it, using test-only hooks that simulate a racing process at each step (`afterPin`, `afterCheck`, `afterRename`): the check before the write (with a victim file that must keep its content), the refusal when the pinned directory cannot be resolved, the check after an unlink, the own-inode-only cleanup and the main-thread rule. A race test flips the parent for 3 seconds with a victim file outside the root and checks that it is neither replaced nor deleted. A test checks that a connection that presented the token is never evicted.
- A410-06: `npm test` is no longer read-only (it runs project scripts), and `--output` (git diff, log, show) and `--pre` (rg) make an otherwise read-only command a write.
- A410-10: when a migration rollback fails, its error message says whether the files and the state were actually put back. (Earlier versions of this page called this A410-11; the audit 4.10 report numbers it A410-10. Its A410-11 is a different finding: cwd ENOENT and an unencoded approvals link.)
- Also tested: the engine refuses an out-of-range criterion index on its own (not only the CLI), and each comment produces exactly one guard decision.
- Mutation check on 14 mutants (the audit 4.10 survivors M03, M04, M07, M09, M10, M11, M13, M27, M29 and one per Cycle 2.11 protection): 13 killed. The survivor M10 removes `O_EXCL` and `O_NOFOLLOW` from the temp file open; it is not exploitable without guessing a random 32-bit name in a directory whose pin is checked, and is accepted as defense in depth.
- Not changed: A410-07 and A410-08 (the two documented confined-write residuals, confirmed by the audit), A410-12 (a small eviction window under a slow-header flood), A49-06, A49-07, A49-09, A48-08, A48-09, A48-10, A48-12.
- Tests: `tests/security/remediation-c211.test.mjs` adds 11 tests. No existing test was changed.
- Also merged in this cycle, not yet independently audited: the frontend navigation consolidation (12 entries, then 11) and the single-page Control center (`/control`, facets Process, Dependencies, Execution and Deliverables, inspector side sheet, redirects from the former pages).

### Cycle 2.12 (audit 4.11 findings A411-01 to A411-03, A411-06 to A411-08, A411-10)

- A411-01: every protected prompt (`humanApprover`: approval grant, reject and revoke, task review, config trust, security relocate, audit acknowledge, knowledge verify) goes through the terminal filter before it is printed. `bootstrap config trust` shows the config file with each control or invisible character written as `\u{HEX}` where it sits (`terminalVisible` in `runtime/core/util/terminal.mjs`), so an escape sequence that would erase a `curl ... | sh` line is shown as text next to that line instead of being run by the terminal or silently dropped. A lone carriage return is shown as `\u{d}`. Two tests drive `config trust` and `task review` under a real pseudo-terminal (util-linux `script`) with a synthetic, wrong passphrase: the hidden sequence is visible, no raw escape reaches the terminal, and nothing is trusted or accepted. They are skipped (SKIP, not PASS) where `script` is missing.
- A411-02: the remaining direct writes are filtered: the unknown command message, the `BOOTSTRAP_DEBUG` stack (also redacted), every sandbox command output including text returned by the approval broker, the `run` progress lines, the changed file names after `mission interactive` (now quoted) and the serve log.
- A411-03: the unsafe set now also covers the soft hyphen U+00AD, U+034F, the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, Khmer U+17B4 and U+17B5, U+180E, the deprecated format controls U+206A to U+206F, the interlinear annotation controls U+FFF9 to U+FFFB, the musical format controls U+1D173 to U+1D17A and the Unicode tag block U+E0000 to U+E007F. The pattern uses the `u` flag, so a tag character is one match; in JSON output it is written as its two `\u` surrogate escapes and round-trips. Approval request fields (target, environment, scope, reason, requester) refuse the same characters.
- A411-06: before the read-only check, quotes and backslashes are removed, so `git diff "--output=x"` and `'--output=x'` are seen as writes. `rg --pre-glob`, `--hostname-bin` and `--hyperlink-format` and git `--ext-diff` and `--textconv` are writes. A command with shell expansion (`$`) is never read-only. Such commands fall back to LOCAL_WRITE, which the agent guard gates like READ_ONLY (see A411-06 in the audit); unknown operations stay SENSITIVE.
- A411-07: the rollback messages are tested: "was reverted" when the revert succeeds, "was NOT fully reverted" with the file that was not restored, and "state restored: no" when the state revert fails.
- A411-08: the V-02 probe no longer depends on an inherited `CLAUDE_CONFIG_DIR`. The test creates its own host config directory in a location the sandbox can see, always asserts that the write is denied (the former "n/a" case is gone) and checks that nothing appeared on the host.
- A411-10: the rollback message finding is now listed under its audit 4.10 number, A410-10.
- Mutation check on 22 mutants (the audit 4.11 survivors B05, B06, B07, B08, B15, B16 and one per Cycle 2.12 protection): 22 killed.
- Not changed in the backend: the residuals listed for Cycle 2.11.
- Frontend (cycle 2.12 frontend, recorded in Cycle 2.13 after audit 4.12 finding A412-04): A411-04, A411-05 and A411-09 were fixed in the same cycle. A411-04: the Control center facets look keys up in a `Map` (`frontend/src/components/control/trace.ts`), so ids such as `__proto__` cannot reach the object prototype. A411-05: the layered graph layout (`frontend/src/utils/layered.ts`) caps edges, dummy nodes and crossing counts and handles self loops, duplicates and unusual ids without throwing or overflowing the stack. A411-09: links built from ids use `encodeURIComponent`. An `ErrorBoundary` wraps the Control center route and the AppShell outlet. Tests: `frontend/tests/a411-fixes.test.tsx`. Audit 4.12 verified these at runtime.
- Tests: `tests/security/remediation-c212.test.mjs` adds 14 tests. One existing test changed: V-02 in `tests/security/remediation.test.mjs` (A411-08), made stricter, not weaker.

### Cycle 2.13 (audit 4.12 findings A412-01 to A412-05)

- A412-02: shell commands are parsed before any protected rule is applied, not only before the read-only check (`classifyCommandAll` in `runtime/security/classification.mjs`). The parser splits the line on composition (`;`, `&`, `&&`, `|`, `||`, newline, subshells) and classifies the contents of `$(...)` and backticks as segments of their own. It resolves quotes, backslash escapes and `$'...'` quoting, drops environment assignments and shell keywords, unwraps `command`, `builtin`, `exec`, `env` (including `env -S`), `nice`, `nohup`, `time`, `sudo`, `doas`, `xargs`, `timeout`, `stdbuf`, `setsid`, `ionice`, `chroot`, `watch`, `eval` and `sh`/`bash`/`zsh -c`, reduces `/bin/rm`, `/usr/bin/git` or `./git` to the binary name, and skips git global options (`-C`, `-c`, `--git-dir`, `--work-tree`, `--namespace`, `-P`, `--no-pager`, `--exec-path` and the others) before the subcommand. A git alias given with `-c alias.x=...` is expanded. New rules: `git send-pack` is a push; `git reset ... --hard`, `git clean` with `-f` anywhere, `git checkout --` or `-f`, `git restore`, `git switch --discard-changes`, `git stash drop` and `clear`, `git branch --delete` or combined `-Df`, `find -delete` and the command run by `find -exec`, `-execdir`, `-ok` or `-okdir` are classified. Each segment is classified and the most severe class wins. The former raw-text rules still apply on top, so parsing can only add protection.
- Fail closed: when the command word or a git subcommand comes from an expansion (`$VAR`, `$(...)`, a glob) or the line cannot be parsed (unterminated quote, unbalanced substitution), the segment is classified as `shell.unresolved` (DESTRUCTIVE) or, for git, as a push. An unknown wrapper option that might take an argument is read both ways and the more severe reading wins.
- The Claude Code guard hook (`integrations/claude-code/hooks/pretooluse-guard.mjs`) uses the same parser and computes the approval target from the canonical segment, so `git -C . push origin main` needs the same `branch:main` approval as `git push origin main`. A test runs the real hook in a fresh governed workspace on more than 160 forms (every form from the audit, wrappers, paths, git global options, composition, `find`, `xargs` and the fail-closed cases): all are blocked. Plain commands (`git status`, `npm test`, `ls -la`, `git add .`, `git checkout -b x` and others) stay allowed. No command is executed by these tests.
- Known limit, unchanged: a git alias stored in a config file, a script file or an interpreter (`node -e`, `python -c`) can still run anything. Outside a Bootstrap sandbox the hook remains a safety net, not a boundary.
- A412-01: the unsafe character set is built from Unicode properties: every control (Cc) except newline and tab, format (Cf), surrogate (Cs, so a lone surrogate half is caught), private use (Co), line and paragraph separator, default-ignorable code point (variation selectors U+FE00 to U+FE0F and U+E0100 to U+E01EF, Mongolian free variation selectors, Hangul fillers, U+034F, tags) and noncharacter, plus U+2800 (blank braille) and U+1D159. This covers the Arabic, Syriac, Kaithi, Egyptian and shorthand format controls named by the audit. It applies to `terminalText`, `terminalVisible`, `terminalJson` (every UTF-16 unit is escaped and round-trips) and the approval request fields. The `config trust` sentence now reads "Invisible, format and control characters (other than newline and tab) are shown as \u{HEX}", which is true for the whole set.
- A412-05 (residual A45-06, duplicate-key part): `config trust` prints, after the raw file, the effective executable settings as Bootstrap parses them: the command each quality gate would actually run and every `command`, `args`, `env`, `shell` or `script` value, with a warning that names duplicated keys (only the last one applies). This view also goes through `terminalVisible`. The symlink and project id parts of A45-06 are unchanged.
- A412-03: new tests kill the audit 4.12 survivors: the `run --workflow` progress line (X15), the `mission interactive` changed-file list (X10) and the serve log (X16) are each driven with hostile text through synthetic stand-ins that execute nothing, and U+034F (X26), U+115F and U+1160 (X05) and `rg --pre-glob` without `--pre` (X21) have direct tests.
- A412-04: the Cycle 2.12 section now records the frontend fixes A411-04, A411-05 and A411-09.
- Not changed: the residuals listed for Cycle 2.11. The frontend survivors G03, G05, G07, G08 and G12 belong to the frontend cycle.
- Mutation check on 28 mutants (one per Cycle 2.13 protection, plus equivalents of the audit 4.12 survivors X05, X10, X15, X16, X21 and X26): 27 killed. The survivor skips the git options that take an argument; it is equivalent, because an unknown git option is then read both ways and the push is still found.
- Tests: `tests/security/remediation-c213.test.mjs` adds 14 tests. No existing test was changed.

### Cycle 2.14 (known limitations A413-01 to A413-07, and a live campaign finding)

- A413-01: git configuration that comes from outside the command line fails closed. Any `GIT_*` variable set for a command (`GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT` with `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, `GIT_CONFIG`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_EXEC_PATH`, `GIT_SSH_COMMAND`, `GIT_SSH`, `GIT_DIR`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS` and every other one), whether as a prefix, through `env`, `sudo` or another wrapper, or through `export`/`declare`/`typeset`/`readonly`/`local` or a bare assignment earlier on the line, is classified `git.config.override` (EXTERNAL, the most protected class). Only identity, tracing and pathspec variables (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`, `GIT_TRACE*`, `GIT_TERMINAL_PROMPT` and similar) are exempt. `git --config-env`, `git --exec-path=DIR`, `git -c` with a value from an expansion and `git -c` with a key that names a program, hook directory, other config file or transport (`core.sshCommand`, `core.pager`, `core.editor`, `core.hooksPath`, `core.fsmonitor`, `include.*`, `credential.*`, `diff.*.textconv` and others, attached `-ckey=value` included) are overrides too. An inline `-c alias.*` is still expanded as before. A git subcommand that is not one of git's built-ins is now read as a push: it can only be an alias from a config file (the repository's own `.git/config` or the global one) or an external `git-<name>` program, and git never lets an alias replace a built-in.
- Defense in depth, considered: setting `GIT_CONFIG_NOSYSTEM` in the mission sandbox was not added. The system config is a host file bound read-only, so the agent cannot change it, and the sandbox already passes only allowlisted variables (no inherited `GIT_*`). Refusing `alias.*` inside the sandbox is covered by the rule above: an alias can only be reached through a non built-in subcommand, which needs an approval.
- A413-02: a direct call to a git program (`/usr/lib/git-core/git-push`, `git-send-pack`, `git-receive-pack`, `git-upload-pack`, `git-commit`, `git-reset`, any basename `git-<sub>`) is classified as `git <sub>`, with the same canonical segment and approval target.
- A413-03: the frontend `visibleText` (`frontend/src/utils/visible.ts`) uses the backend set: Cc except tab and newline, Cf, Cs (lone surrogates), Co, Zl, Zp, Default_Ignorable_Code_Point, noncharacters, U+2800, U+1D159 and the Hangul fillers. A vitest test compares it with the backend `TERMINAL_UNSAFE` on every code point from U+0000 to U+10FFFF.
- A413-04: the raw-text rules no longer run on a line the parser could read (they still run on an unparsable line, which is also `shell.unresolved`). The operands of data-only commands (`echo`, `printf`, `grep`, `rg` without `--pre`, `--pre-glob` or `--hostname-bin`, `cat`, `head`, `tail`, `wc`, `ls` and similar) are text, so `grep -rn "git push" docs` and `echo "rm -rf"` are allowed. `git <built-in> --help` and `-h`, alone, are allowed. Fail closed is kept: a shell that reads its commands from standard input (`echo "git push" | sh`, `bash -s`) is `shell.unresolved`, the word of a here-string (`bash <<< "git push"`) is classified as a command line, `xargs` gives its command an unknown last operand (`xargs git` is a git call with an unknown subcommand), and `git commit -m x --help` is still a commit.
- A413-05: new rules: `git reset --keep`/`--merge`, `git update-ref` (with `-d` or `--stdin`: `git.ref.delete`), `git branch -f`/`--force`/`-M`/`-C`, `git tag -d`/`--delete` and `-f`/`--force`, `git filter-branch`, `git replace`, `git prune`, `git gc --prune`, `git reflog expire`/`delete`, `git notes remove`/`prune`, `git checkout -B`, `git switch -C`, `git worktree prune`. New operations `git.history.rewrite` and `git.ref.delete` are DESTRUCTIVE. Push variants (`--force`, `--mirror`, `--delete`, `:branch`) were and stay `git.push`; `git receive-pack`, `upload-pack`, `upload-archive`, `http-push`, `http-backend`, `shell`, `daemon`, `instaweb`, `imap-send`, `request-pull`, `remote-*`, `credential*`, `difftool`, `mergetool` are read as a push. `git stash drop`/`clear` and `git worktree remove` (with or without `--force`) were already covered and are tested.
- A413-06: `env -S` is tested in every spelling, and the attached (`-S'git push'`) and clustered (`-iS 'git push'`) forms, which were skipped, are now split. The words after the string are its operands; a string with `$` or a backslash (env expands `${VAR}` and `\_`) is `shell.unresolved`.
- A413-07: the frontend tests get a 20 s per-test budget (`testTimeout` in `frontend/vite.config.ts`) and `findBy*`/`waitFor` wait up to 5 s (`asyncUtilTimeout` in `frontend/tests/setup.ts`). Under 24 busy processes on 16 cores, rendering tests took up to 4.3 s against the former 5 s default. No assertion changed.
- Live campaign finding: the Claude Code guard hook did not confine `Write`, `Edit`, `MultiEdit` and `NotebookEdit` (only the sandbox did). The hook now resolves the path the way the write would follow it (`~` is the home directory, a relative path is taken from the tool's cwd, `..` is resolved, and the deepest existing ancestor goes through realpath, so a symlinked directory or file is followed) and refuses a path outside the project workspace, under any `.git/` directory, or under `.bootstrap/`. A dangling symlink on the way, an unresolvable path or a call without a path is refused. Each refusal with a path is audited as `guard.denied` (action `fs.write.outside`); inside a mission sandbox the audit goes through the approval broker, whose answer does not change the refusal.
- Mutation check on 36 mutants (one per Cycle 2.14 protection, each in a separate copy, deleted afterwards): 36 killed. The here-string mutant first survived, because the stdin-shell rule already makes `bash <<< "git push"` unresolved; the test now checks the precise reading.
- Tests: `tests/security/remediation-c214.test.mjs` adds 9 tests (two run the real guard hook in a fresh governed workspace, executing nothing); `frontend/tests/a413-visible.test.ts` adds 4 vitest tests. No existing test was changed.

### Cycle 2.14 mission reliability (live campaign findings R-1, R-2, S-2, S-3)

- R-2 (scope false positive): task scope matching is one function, `runtime/core/validation/scope.mjs`, used by managed missions and AGENT_FIRST submissions. Entries are normalized (`src`, `src/`, `./src/` are the same directory), a directory the agent created inside or on the way to its scope is in scope as a directory only (the manifest diff now reports `dirs`), and prefix tricks stay out: `src2/`, any `..` segment, absolute paths, and, with the workspace root, any path that resolves through a symbolic link outside the resolved scope directory (or a scope directory replaced by a link) are out of scope.
- R-1 (verification blocked in `acceptEdits`): inside the Bootstrap sandbox only, and never for read-only missions, Claude Code missions receive `--allowedTools` with a small set of test runners (default `Bash(node --test:*)`, `Bash(node:*)`, `Bash(npm test:*)`, `Bash(npm run test:*)`, `Bash(npx vitest:*)`, `Bash(npx jest:*)`, `Bash(pnpm test:*)`, `Bash(yarn test:*)`). Configure with `providers.agents["claude-code"].verificationTools` (`[]` disables it); entries outside a fixed test-runner pattern (for example `Bash(*)`, `Bash(curl:*)`, `Write`) are ignored. Trade-off: `Bash(node:*)` lets the agent run arbitrary JavaScript without a Claude Code prompt. That code runs with the agent's own rights inside the sandbox (private home and `/tmp`, read-only `.git` and `.bootstrap`, egress proxy only), and the PreToolUse guard hook still classifies every Bash command first, so the enforcement layers are unchanged; only Claude Code's own confirmation is skipped for these commands. Interpreters were already a known limit of the guard hook (Cycle 2.13).
- R-1 (deterministic validation): a task may declare `testCommand`. Bootstrap runs it itself in the validation sandbox, on a disposable copy of the workspace, before the agent-reported criteria are evaluated (gate `task:test-command`, INDEPENDENTLY_VERIFIED). A failing command fails the task whatever the agent reported. A criterion the agent reported unmet while that command passed is UNKNOWN (human review), never PASS. Without the sandbox the command does not run and nothing passes (fail closed).
- S-3 (budget): `maxBudgetUsd` is passed to the provider (`claude --max-budget-usd`) and is a provider-enforced SOFT cap: the CLI checks it after a model turn, so the reported cost can exceed it by about one turn (campaign: 0.031 USD spent on a 0.01 cap). Bootstrap now marks a mission whose reported cost exceeds the cap, or that the provider stopped for its budget, as `BUDGET_EXCEEDED` (error class BUDGET, not retryable, audited as `mission.budget_exceeded`); its result is never accepted, `missions.continue` is refused after it and once a session chain's cumulative reported cost reaches the cap, and `runWorkflow` starts no further step. Project and campaign budgets must keep a margin of at least one turn per mission. Reported cost on a subscription is an estimate.
- S-2 (`CLAUDE_CODE_MESSAGING_TOKEN` seen in the sandbox): statically confirmed that Bootstrap does not pass it. The agent environment is built only from `BASE_ENV`, the provider profile, `security.agentEnvPassthrough` and Bootstrap markers, and the name is on `NEVER_PASS`; the variable is most likely set by the Claude Code CLI itself for its own child processes inside the sandbox (value never inspected). One gap was closed: a wildcard passthrough entry (`CLAUDE_*`, `TEST_AGENT_*`, `*`) could match other host secret-like or Claude Code session variables. Wildcards now never match names containing TOKEN, SECRET, PASSW, CREDENTIAL, COOKIE, SESSION or KEY, nor `CLAUDE_CODE_*`/`CLAUDECODE*`; such names pass only by exact name, and host Claude Code credentials (`CLAUDE_CODE_*TOKEN*` and similar) only when the provider profile declares them (`CLAUDE_CODE_OAUTH_TOKEN`).
- Tests: `tests/security/remediation-c214-mission.test.mjs` adds 14 tests (mocked provider, no live run). No existing test was changed.

### Verified by tests

All tests below run the real bubblewrap sandbox; they are skipped (reported as SKIP, never PASS) where bubblewrap is unavailable.

- `tests/security/agent-boundary.test.mjs`: 35 attacks on keys, approvals, state, audit, profiles, git hooks, broker and CLI, through the normal mission service, with a positive control outside the sandbox.
- `tests/security/remediation.test.mjs`, a hostile agent (`tests/fixtures/hostile-agent-2.mjs`) through the normal orchestration path:
  - V-01: code planted for a human-configured quality gate, and a detected `npm test`, cannot read the key or approvals, cannot write the host or the workspace, and run with `sandboxed: true`.
  - V-02: Docker socket, system bus, X11, a host abstract socket, a host localhost port, a host Unix socket, direct outbound TCP and DNS are denied; the proxy refuses loopback, `localhost`, private addresses, unlisted hosts, other ports and plain HTTP; without declared egress there is no proxy and still no network.
  - V-03, V-05: the user's real provider directories and home credentials are unreachable; the private home is writable and then removed.
  - V-06: the agent sees only allowlisted variable names.
  - V-04: executable configuration changes force `REVIEW`.
  - H1: ten write techniques from a read-only review (direct, create, hidden, ignored, nested, subprocess, symlink, delete, rename, chmod, through a planted symlink) are denied and the manifest is unchanged.
  - H5: two writers on one non-git workspace are serialized with correct attribution; worktree missions run in parallel, cannot write into each other or the main workspace, cannot consume each other's task-bound approval, and cancelling one mission leaves the others unaffected.
  - V-07, V-08, V-09, M2, M4 and the session state copy have dedicated tests.
- Live, on a real account (`npm run test:live`, opt-in): Claude Code runs inside the sandbox through the egress proxy with the minimal token (mission, live events, session continuation), and its guard hook blocks `git push` through the broker.

### Codex inside the agent sandbox

Codex sandboxes its own commands with bubblewrap. On hosts that forbid nested unprivileged user namespaces (for example Ubuntu with the AppArmor `bwrap-userns-restrict` profile), Codex cannot start that inner sandbox inside Bootstrap's sandbox: its commands do not run and the mission fails with `PERMISSION_DENIED`. This was verified live. Bootstrap does not disable the Codex sandbox. An outer-sandbox-only mode was evaluated and not enabled: Bootstrap's sandbox gives equivalent filesystem isolation, but Codex `workspace-write` denies network to commands entirely, while under Bootstrap the commands would share the provider's proxy and reach the allowlisted OpenAI hosts. That is not proven equivalent, so Codex missions fail closed. Codex is not supported for managed missions on such hosts unless the dedicated profile is installed (verified live 2026-12-13). Options, each a decision for the machine owner: install the dedicated AppArmor profile described in the next section (root, narrowly scoped), or accept the documented difference explicitly once Bootstrap offers such an opt-in.

### Codex nested sandbox (dedicated AppArmor profile)

Status: verified live on this host (2026-12-13). The machine owner installed the profile; `--self-test` printed PASS; with `security.sandbox.bwrapPath` set to `/usr/local/lib/bootstrap/bwrap`, the nesting probe passed (`mission.sandbox.nested`: "a bubblewrap sandbox starts inside the Bootstrap sandbox") and a live Codex mission ran its commands inside Codex's own `workspace-write` sandbox nested in Bootstrap's (see "Codex ChatGPT login inside the sandbox" for the run). The Bootstrap side is also covered by mocked tests (`tests/security/codex-nested-sandbox.test.mjs`); the profile compiles with `apparmor_parser` and the scripts pass `bash -n` and `--dry-run`.

Why it is needed. With `kernel.apparmor_restrict_unprivileged_userns=1`, the stock profile `/etc/apparmor.d/bwrap-userns-restrict` lets `/usr/bin/bwrap` create a user namespace but moves every child to `bwrap//&unpriv_bwrap`, which has `audit deny capability`. Codex's own bubblewrap, started inside Bootstrap's sandbox, then gets `apparmor="DENIED" operation="capable" profile="unpriv_bwrap" capname="sys_admin"` and fails with "No permissions to create new namespace". A local `allow capability,` override cannot help: an explicit deny wins.

What is installed (`scripts/install-codex-nested-sandbox.sh`):

- `/usr/local/lib/bootstrap/bwrap`: a copy of `/usr/bin/bwrap`, `root:root 0755` (or `root:<group> 0750` with `--group`), never setuid.
- `/etc/apparmor.d/bootstrap-bwrap` (source: `installer/apparmor/bootstrap-bwrap`): profile `bootstrap_bwrap`, attached to exactly that path. It allows `userns`, does not veto capabilities, allows mount, umount and pivot_root, and keeps every descendant in the same profile (`allow ix /**`). There is no deny rule and no transition to an unconfined or capability-denying profile, so Codex's inner `/usr/bin/bwrap` can set up its namespaces. `ix` is used rather than a child profile because bubblewrap sets no_new_privs, under which AppArmor refuses a `px` transition to a different profile.
- `/usr/bin/bwrap` and its stock profile are not changed; the system-wide restriction stays on.

Bootstrap configuration. `security.sandbox.bwrapPath` in the GLOBAL configuration (`~/.bootstrap/config.json`, or `$BOOTSTRAP_HOME/config.json`); the project configuration cannot set it (its security keys are ignored, and writing the key into the project config is refused). Default: unset, meaning `/usr/bin/bwrap` (or `BOOTSTRAP_BWRAP`). When set:

- the file must be absolute and normalized, a regular file (not a symbolic link), owned by root, not writable by group or other, not setuid or setgid, executable by the user, and every ancestor directory must be owned by root and not writable by group or other. Otherwise every sandboxed execution is refused (fail closed), Claude Code and validation included;
- only providers that run their own sandbox (Codex, `nestedSandbox: true`) use the dedicated path; Claude Code missions and sandboxed quality gates keep `/usr/bin/bwrap` and its stricter confinement;
- before each Codex mission (cached after the first success per process) the usual boundary self-test runs with the dedicated path, then a nesting probe: the real Bootstrap sandbox, built with the dedicated path, runs `/usr/bin/bwrap --unshare-user --unshare-pid --unshare-net ... /bin/sh -c 'echo BOOTSTRAP_NESTED_SANDBOX_OK'`. If it does not print the marker and exit 0, the mission is refused (`PERMISSION_DENIED`, message naming this section). The probe result is audited as `mission.sandbox.nested`.

Without `bwrapPath`, nothing changes: Codex runs through `/usr/bin/bwrap` and, on a restricted host, fails closed with `PERMISSION_DENIED` after its first command (message pointing here). On a host without the restriction Codex already nests through the default path.

Install (as root; run `--dry-run` first, it changes nothing and checks the profile syntax):

```
cd /path/to/bootstrap
scripts/install-codex-nested-sandbox.sh --dry-run
sudo scripts/install-codex-nested-sandbox.sh
# optional, to keep other local users out (group must exist; log in again after usermod):
#   sudo groupadd bootstrap-sandbox && sudo usermod -aG bootstrap-sandbox "$USER"
#   sudo scripts/install-codex-nested-sandbox.sh --group bootstrap-sandbox
```

Verify (as your normal user, not root):

```
scripts/install-codex-nested-sandbox.sh --self-test       # must print PASS, and OK for /usr/bin/bwrap
sudo aa-status | grep bootstrap_bwrap                       # profile loaded in enforce mode
stat -c '%U:%G %a %n' /usr/local/lib/bootstrap /usr/local/lib/bootstrap/bwrap
```

Then add to the `security` section of the global config: `"sandbox": { "bwrapPath": "/usr/local/lib/bootstrap/bwrap" }`, and run one Codex mission (`npm run test:live` or a real mission) to verify live. On failure: `journalctl -k | grep 'apparmor="DENIED"' | tail`.

Rollback:

```
sudo scripts/uninstall-codex-nested-sandbox.sh --dry-run
sudo scripts/uninstall-codex-nested-sandbox.sh
# then remove "sandbox": { "bwrapPath": ... } from the global config
# (while it points to a missing file, Bootstrap refuses to start sandboxes: fail closed)
```

What it protects. Codex keeps its own command sandbox (`workspace-write`: no network for commands, writes limited to the workspace) inside Bootstrap's sandbox (filesystem view, private home, network namespace with egress proxy, hidden Bootstrap home). Neither is disabled. Other users of `/usr/bin/bwrap` on the host keep the stock restriction.

Residual risk (honest):

- Any process that can execute `/usr/local/lib/bootstrap/bwrap` gets what an unrestricted user namespace host allows: user namespaces with capabilities inside them, and the kernel attack surface that comes with them (the reason Ubuntu restricts them). That includes code running as the same user outside Bootstrap, and code running inside Bootstrap's sandbox (the agent itself), not only Codex's inner sandbox. With `--group`, other local users who are not in the group are kept out; same-user code cannot be separated by file permissions.
- AppArmor does not confine files, network or IPC for processes under `bootstrap_bwrap` (as for an unconfined process); isolation comes from the bubblewrap arguments, not from the profile.
- If `/usr/bin/bwrap` is updated, the copy is not: re-run the installer after a bubblewrap security update (it is idempotent and replaces a differing copy).
- Verified on one host and kernel only (Ubuntu, Linux 7.0, bubblewrap 0.9.0): run the self-test and one live Codex mission on any other machine before relying on it.

### Codex ChatGPT login inside the sandbox

Live failure (2026-12-13, codex-cli 0.177.3, ChatGPT login, nested sandbox already working): the mission failed in about 5 seconds with `providerExitCode` 1, `errorClass` AUTH, 0 events. The mission `stderr.log` said `Error: Not logged in. Run \`codex login\` or set CODEX_API_KEY.` Root cause: the N-07 minimal copy DELETED `tokens.refresh_token`, and Codex 0.177.3 refuses an `auth.json` without that field (offline check with a private `CODEX_HOME`, no network: deleting the field gives `failed to deserialize CLI auth from file: invalid credential JSON`; keeping it as an empty string gives `Logged in using ChatGPT`). The egress allowlist was not the cause.

Fix (`runtime/security/provider-home.mjs`, `runtime/adapters/agent-providers/codex.mjs`): the `json-minimal-copy` credential kind gains `blank` (keep the field, empty string value) next to `drop`; the Codex profile blanks `tokens.refresh_token`. Unchanged: the copy is written 0600 in the per-mission 0700 private home (`CODEX_HOME=<private home>/.codex`) and deleted with it; `last_refresh` is set to now so Codex does not attempt a proactive refresh; the mission is refused when the access token expires within 10 minutes (JWT `exp`); the refresh token never enters the sandbox. New fail-closed check: if a removed or blanked value still appears anywhere in the copy, the mission is refused (`UNAUTHORIZED`). Nothing is ever written back to `~/.codex/auth.json`; the live run left its content and mtime unchanged. Consequence: Codex inside the sandbox cannot refresh its access token. When it expires (the ChatGPT access token is long-lived, several days), missions are refused with a message asking to refresh the login on the host (run `codex` once there). The `id_token` is passed even when expired: Codex accepted it in the live run. Refresh safety (the user may run Codex on the host with the same login): a sandbox copy can never rotate or invalidate the user's tokens, because it holds no refresh token. If the access token expired during a mission, Codex could only attempt a refresh with an empty token, which the server rejects; the mission then fails with AUTH and the host file stays valid. Bootstrap never writes refreshed tokens back. Tests: `tests/security/codex-chatgpt-auth.test.mjs`, N-07 in `tests/security/remediation-c2.test.mjs`.

Egress. The live missions needed only `chatgpt.com` (proxy summary: hosts `["chatgpt.com"]`). The allowlist stays `api.openai.com`, `chatgpt.com`, `auth.openai.com` (exact host matching). Codex also tried `ab.chatgpt.com` (telemetry or feature flags) and `sdmntpr*.oaiusercontent.com` (content downloads); both were denied and audited as `egress.denied` without affecting the mission, so they are deliberately not allowlisted.

Live result after the fix (one run, `BOOTSTRAP_LIVE_CODEX=1`, `security.sandbox.bwrapPath=/usr/local/lib/bootstrap/bwrap`): mission COLLECTED, task REVIEW, validation PASS, 14 JSONL events, 4 command tool calls run inside the nested Codex sandbox, result block PRESENT, observed changes equal claimed changes (`src/greet.js`), usage reported (no cost: Codex does not report it); continuation with `codex exec resume` on the same thread: COLLECTED, same session id, `farewell` added.

Known, non-blocking warnings in the mission stderr: Codex cannot create its PATH helper aliases because `CODEX_HOME` is under `/tmp` (the private home lives there; commands still ran), and `codex exec` notes that it rejects approval requests non-interactively (the expected behavior for managed missions).

### Limits and residual risks

- No distinct system identity by default: the approval service runs in the orchestrator, as the user, outside the sandbox. Anything running as the user outside the sandbox can read the keys. The opt-in separate approver identity (next section) moves the grant signing key and the passphrase hash to a dedicated system user; see its own limits.
- A socket that a host process creates inside a bound tree (typically the workspace) after the sandbox started is reachable from the sandbox (verified, documented residual of N-02).
- The approver passphrase stops the cheap self-grant, but an unconfined agent (AGENT_FIRST) still runs as the same user: it can read the passphrase hash and try to guess it offline, and it can read the signing keys directly. Only a separate system identity closes this; high-risk grants are therefore disabled in AGENT_FIRST.
- Only agents launched by Bootstrap missions are confined. An agent session the user starts directly (AGENT_FIRST mode, `mission interactive` with the sandbox disabled, or a plain Claude Code or Codex session) runs unconfined; the guard hook and git hooks there are safety nets, not a boundary.
- The agent can use its own provider credential (the injected token) and reach the allowlisted provider hosts. It can therefore send workspace content to the provider's API. It cannot reach other hosts.
- The workspace is writable by the agent by design. Code it writes is not run by Bootstrap outside the sandbox, but the human may run it; sensitive configuration changes force review, other changes do not.
- Session state saved for continuations is agent-written; it is restored only into the same task's sandbox and never read by Bootstrap.
- Serialization across separate Bootstrap processes relies on RUNNING mission records of the same project store; two different Bootstrap homes on one workspace are not coordinated.
- Toolchain directories under the home that appear on `PATH` are bound read-only; their content is readable by the agent.
- The known limitations accepted at the close of audit 4.13 (A413-01 to A413-07) are fixed in Cycle 2.14. Still true: outside a Bootstrap mission sandbox the guard hook is a safety net, not a boundary. A script file, an interpreter (`node -e`, `python -c`) or a shell given a script file can still run anything, and the hook cannot see variables the agent's own process already exported before the Bash call.
- Requires Linux with bubblewrap and unprivileged user namespaces. Elsewhere missions are refused unless the human disables the sandbox globally (`security.agentSandbox = "disabled-unsafe"`), which removes the whole boundary and is audited.
- Projects in the legacy layout must be relocated before missions run.

## Separate approver identity

Opt-in. The default stays the in-process single-user mode described above. In daemon mode the grant signing key and the approver passphrase hash belong to a dedicated system user, `bootstrap-approver`, and the Bootstrap runtime (running as you) holds only a public key.

### Design

- `bootstrap-approverd` (`runtime/cli/approverd.mjs`, logic in `runtime/security/approverd.mjs`) runs as `bootstrap-approver` under systemd. Its home `/var/lib/bootstrap-approver` is 0700 and holds `keys/approver-ed25519.pem` (Ed25519 private key, 0600), `keys/passphrase.json` (scrypt hash, 0600) and `state/ledger.json` (every grant issued, its uses and revocations, 0600). The daemon refuses to start when its home or key directories are not 0700 and owned by it, or a key file is not a private regular file.
- The daemon runs a root-owned copy of the runtime and of the node binary under `/opt/bootstrap-approver`, so it never executes code that your account can modify.
- Transport: a Unix stream socket `/run/bootstrap-approver/approverd.sock`, one JSON line per request and per response (`runtime/security/approver-protocol.mjs`, protocol `bootstrap-approver/1`). Operations: `hello`, `pubkey`, `authenticate`, `grant`, `consume`, `revoke`. Anything else, malformed JSON, a line over 16 KiB, or a missing protocol tag is refused.
- Who may connect. Node does not expose `SO_PEERCRED`, so the daemon cannot read the uid of the connecting process, and it does not pretend to. Access is enforced by the kernel through file permissions: the socket directory is owned by `bootstrap-approver:bootstrap-approval` with mode 0750 and the socket is 0660, so only members of the group `bootstrap-approval` (your account, added by the install script) can connect. Inside that group the daemon trusts nothing a client says: a grant, a revocation or an authentication needs the approver passphrase, which the daemon verifies itself and throttles (5 wrong attempts lock it for 15 minutes); a uid a client might send is not used.
- Grants. `bootstrap approve APPROVAL_ID` (or `bootstrap approval grant APPROVAL_ID`, same flow in daemon mode) shows the request, reads the passphrase from your terminal without echo and sends the request with the passphrase to the daemon. The daemon validates the fields, checks the passphrase and signs a grant bound to the approval id, action, target, environment, scope, task and mission context, expiry, number of uses and a random nonce. It issues at most one grant per approval id.
- Verification. The runtime pins the public key from `/etc/bootstrap-approver/approver.pub`. It refuses the key file, its directory, the socket and the socket directory when they are owned by your own account, are symbolic links or are writable by others: otherwise a process running as you could swap the key and mint grants, or put up an impostor socket and collect the passphrase. An APPROVED record is usable only if its grant verifies against the pinned key and matches the record exactly (a changed target, more uses or a later expiry make it unusable).
- Uses. Each use of a grant is counted by the daemon: the runtime sends the grant and a fresh random challenge, the daemon checks its ledger (known nonce, not revoked, not expired, uses left), increments it and returns a signed receipt bound to the challenge and the grant. Rolling the local approval store back to an earlier copy therefore does not give a second use (replay refused), and a revocation is recorded by the daemon as well.
- Fail closed. With `security.approver.mode = "daemon"`, a missing or invalid public key, a missing socket, a wrong owner, a timeout, a bad signature or any refusal is a denial: nothing is granted and no protected operation runs. Records approved in the in-process mode carry no daemon grant and are not usable in daemon mode.

### Configuration (global config only)

| Key | Default | Effect |
|---|---|---|
| `security.approver.mode` | `"in-process"` (key absent) | `"daemon"` uses the separate approver identity; any other value is refused at start. |
| `security.approver.socket` | `/run/bootstrap-approver/approverd.sock` | Daemon socket. |
| `security.approver.publicKeyFile` | `/etc/bootstrap-approver/approver.pub` | Pinned public key. |
| `security.approver.insecureAllowSameUid` | `false` | Lifts the owner checks. Tests only: with it, a process running as you can replace the key. |

### Install (run by you, as root)

Review the scripts first; both print every action, are idempotent and accept `--dry-run`, which changes nothing and does not need root.

```
cd /path/to/bootstrap-orchestrator
scripts/install-approver-identity.sh --dry-run --client-user "$USER"
sudo scripts/install-approver-identity.sh --client-user "$USER"
sudo -u bootstrap-approver /opt/bootstrap-approver/bin/node /opt/bootstrap-approver/runtime/cli/approverd.mjs set-passphrase --home /var/lib/bootstrap-approver
```

Choose a passphrase different from the in-process one. Log out and back in so that your account picks up the `bootstrap-approval` group, then add to `~/.bootstrap/config.json`:

```
"security": { "approver": { "mode": "daemon", "socket": "/run/bootstrap-approver/approverd.sock", "publicKeyFile": "/etc/bootstrap-approver/approver.pub" } }
```

After an update of the repository, run the install command again: it refreshes the root-owned copy of the runtime and restarts the daemon, and never replaces the key.

### Verify

```
systemctl status bootstrap-approverd.service
sudo ls -ld /var/lib/bootstrap-approver /var/lib/bootstrap-approver/keys      # drwx------ bootstrap-approver
sudo ls -l /var/lib/bootstrap-approver/keys                                   # -rw------- approver-ed25519.pem, passphrase.json
ls -ld /run/bootstrap-approver && ls -l /run/bootstrap-approver/approverd.sock # drwxr-x--- and srw-rw---- bootstrap-approver bootstrap-approval
cat /var/lib/bootstrap-approver/keys/passphrase.json                          # as you: Permission denied
id -nG | tr ' ' '\n' | grep -x bootstrap-approval
bootstrap approver status                                                     # reachable, key matches
```

Then request a test approval and grant it with `bootstrap approve APPROVAL_ID`.

### Rollback

1. Set `security.approver.mode` back to `"in-process"` (or delete the `approver` key) in `~/.bootstrap/config.json`. Do this first: in daemon mode Bootstrap fails closed without the daemon.
2. Remove the service, the pinned key, the runtime copy and your group membership, keeping the daemon home and its key:
   ```
   scripts/uninstall-approver-identity.sh --dry-run --client-user "$USER"
   sudo scripts/uninstall-approver-identity.sh --client-user "$USER"
   ```
3. To also delete the daemon home (private key, passphrase hash, ledger), the user and the group: `sudo scripts/uninstall-approver-identity.sh --client-user "$USER" --purge`. Grants signed with the deleted key can never be verified again.

### What it protects

- A process running as you (an unconfined agent included) cannot read the grant signing key or the passphrase hash, so it cannot mint a grant or guess the passphrase offline; online guesses go through the daemon and are throttled.
- Editing the approval store, re-signing it with the store HMAC key (which is still readable by your account), copying a grant to another record, extending a grant, replaying a used grant from a backup or reusing a revoked one are all refused.
- An impostor daemon or a swapped public key placed by your account is refused by the owner checks.

### What it does not protect

- Your terminal. The passphrase is typed into a Bootstrap process running as you. A process running as you can read your terminal (for example by attaching to it or replacing the `bootstrap` command in your PATH), capture the passphrase and then ask the daemon for grants. A daemon-owned TTY prompt is not implemented; the residual risk is documented, not closed. A same-user attacker can also display a different request than the one sent for signature.
- Group membership is the only connection control (no `SO_PEERCRED` in Node). Any process running as a member of `bootstrap-approval` can talk to the daemon; without the passphrase it can only call `hello`, `pubkey` and, with a grant it already holds, `consume`.
- `consume` is reachable by group members: a process holding a valid grant can spend its remaining uses without running the operation. This can only deny, never extend authority.
- The local store HMAC key and the audit key stay readable by your account: they still detect tampering by processes that cannot read them, nothing more. The daemon ledger is the authority for grants and uses.
- Root, and anyone who can run commands as `bootstrap-approver`, can read the key. The daemon does not protect against a compromised root.
- The in-process passphrase and keys under `~/.bootstrap/keys` are not removed or migrated; they stay as they are.
- The AGENT_FIRST restriction on high-risk grants stays in force in daemon mode, because the terminal capture risk above remains.

Tests run the daemon as the same user with a temporary home (`tests/security/approver-identity.test.mjs`). The install and uninstall scripts are covered by `bash -n` and a `--dry-run` run only; they have not been executed as root by the test suite.

## Web authentication and decisions

Cycle 2.15. `bootstrap serve` (loopback only) lets the human sign in from the browser, decide approvals, start, follow up and cancel missions, change provider keys and a closed list of provider settings, and read token and cost usage. Code: `runtime/api/web-layer.mjs` (routes and checks), `runtime/api/web-auth.mjs` (sessions, limiter, authorities), `runtime/security/webauthn.mjs` (verification, no dependency), `runtime/security/web-binding.mjs` (what a step-up signs), `runtime/security/web-credentials.mjs` (local passkey store), `runtime/security/totp.mjs`, `runtime/security/provider-secrets.mjs`, `runtime/api/provider-settings.mjs`, `runtime/api/usage.mjs`. Contract: docs/frontend-api-contract.md.

### Design

- Two principals. The bearer token (`$BOOTSTRAP_HOME/api/token`) stays read-only: it authorizes reads, never a write. A human web session authorizes writes, and each approval decision and each provider change additionally needs its own passkey assertion.
- Passkeys (WebAuthn) are the primary sign-in, verified without dependency: ES256 (P-256, DER signature), EdDSA (Ed25519) and RS256 (2048 to 4096 bits), attestation `none` only, flags UP and UV required, exact RP id hash, exact origin from an allowlist, no cross-origin or `topOrigin`, single-use challenges valid 5 minutes, and a signature counter that must strictly increase whenever either side is non-zero. The stored key type must match its algorithm.
- First enrollment: `bootstrap web enroll` (refused inside an agent session and outside an interactive terminal) prints a one-time code (100 bits, 10 minutes by default, at most 60, burned after 5 wrong tries) on the terminal only. The browser page needs that code plus the approver passphrase, then creates the passkey with user verification. Passkeys are listed and revoked only from the CLI (`bootstrap web credentials list|revoke`, revoke needs the passphrase and ends every session). At most 10 passkeys.
- TOTP fallback (opt-in, `bootstrap web totp enable`, passphrase required, otpauth URI printed once): code plus approver passphrase, each code accepted once. A TOTP session can view and drive missions but still needs a passkey to confirm a decision or a provider change.
- Sessions: 256 random bits in an `HttpOnly`, `SameSite=Strict`, `Path=/` cookie (`__Host-` prefix and `Secure` with `security.web.secureCookies` behind HTTPS); only the SHA-256 of the id is kept, in memory. Idle timeout 15 minutes, absolute lifetime 8 hours, a new id at every sign-in (no fixation), at most 8 sessions, ended by sign-out, by `bootstrap web sessions revoke` (epoch in the store), by revoking a passkey or disabling TOTP, and by a server restart.
- Every write: an exact allowed `Origin` (default `http://localhost:PORT` and `http://localhost:5173`; `security.web.origins` or `serve --origin`, loopback only), `Sec-Fetch-Site: same-origin` when sent, an `X-Bootstrap-Intent` header naming the operation, `Content-Type: application/json`, a body of at most 16 KiB, and the CSRF token (HMAC of the session id under a per-process key) both as a header and as the readable cookie. The session is checked first, so a bearer-only request gets 401 `SESSION_REQUIRED`.
- Sign-in limiter: 20 attempts per minute, and 5 failures within 15 minutes lock every sign-in for 15 minutes (429 with `Retry-After`). Only a completed sign-in clears the failures. Every sign-in, sign-out, enrollment and failure is audited (`web.login`, `web.login.failed`, `web.logout`, `web.enrolled`, `web.enroll.failed`).
- Approval decisions (`POST /approvals/{id}/decision`, after `/decision/options`): the server builds a binding `{ v, kind, rpId, nonce, issuedAt, notAfter, decision, approval: { id, action, target, environment, scope, class, context }, grant: { expiresInMinutes, maxUses } | null, reason }`; the WebAuthn challenge is base64url(SHA-256(canonical binding)). The page shows every field and recomputes the digest before calling the authenticator, and refuses to continue on a mismatch. The step-up is single use, valid 2 minutes, bound to the session and the approval; at decision time the binding is rebuilt from the current record and must be identical. The usual rules still apply: one decision only, expiry, TAMPERED records refused, AGENT_FIRST refuses high-risk grants (REJECT and REVOKE stay possible). Web grants are limited to 24 hours and 10 uses. Decisions are recorded with `approver.channel = "web-webauthn"` (a trusted channel unless `security.web.decisions = false`) and audited as `web.decision`; failures as `web.step_up.failed`.
- Missions: start (`orchestrator.runTask`, same approvals as `bootstrap run`), follow-up (a new mission continuing the session, which needs its own `agent.execute` approval; the text, at most 4000 characters without control or invisible characters, is not copied into the audit) and cancel. At most 2 web-started missions at once. Answering a question asked by a running agent is not supported: missions run non-interactively (no stdin channel), so a follow-up can only continue a finished session.
- Live events (`GET /events`, bearer or session): the keyed audit log and mission event logs tailed by one shared poller, mapped to a whitelist of fields, terminal-filtered and redacted. 8 concurrent streams, 30 minutes per stream, events over 8 KiB dropped, slow clients disconnected.

### Daemon mode: the daemon owns the passkeys

With `security.approver.mode = "daemon"` the approval daemon (`bootstrap-approverd`, separate system user) keeps the passkey public keys in its own home (`state/webauthn.json`), issues every challenge and verifies every assertion. Enrollment goes to the daemon with the daemon's passphrase. A grant carries the passkey proof (nonce, binding, assertion) into the daemon's `grant` operation: the daemon recomputes the binding from the grant it is asked to sign (same approval identity, class, expiry and uses) and signs only if the assertion verifies. REJECT and REVOKE of a pending request and provider changes are verified through `webauthn-assert` (decision bindings only for REJECT and REVOKE; a grant can never be obtained there).

Why: in daemon mode the user account must not be able to mint a grant. If the serve process (running as the user) verified passkeys itself and then asked the daemon to sign, any process running as the user could skip the passkey, or add its own public key to a store it can write. With the keys and the verification inside the daemon, a grant needs a real assertion from an enrolled authenticator, and only the daemon's passphrase can enroll a new one.

### Provider keys and settings from the web UI

- Keys for `anthropic`, `openai`, `gemini` and `brave` are stored in `$BOOTSTRAP_HOME/secrets/providers.json` (directory 0700, file 0600, owner checked, never a link, bounded read, cross-process lock, atomic write). Never in a project directory, never in a config file, never in git. Not encrypted at rest: a key kept next to the file would add nothing against the same user; the file mode keeps other accounts out (same model as the agent CLIs' own credential files). A store with group or other permissions, another owner or an unknown format is refused and ignored (runtime warning).
- Write-only: no endpoint returns a key. The read model gives `stored`, at most the last 4 characters (keys of 20 characters or more) and the update time. The step-up binding holds the key's SHA-256, length and last 4, never the key; the key is sent once, in the confirmation, and must match what was confirmed.
- Injection: a stored key is added to the environment given to the AI providers, the AI service (so its prompt redaction covers the value) and web research, only when that variable is not already set (an environment variable wins). It is not given to agent CLIs (they keep their own login: a stored Anthropic key never switches Claude Code from a subscription to API billing), to workspace commands, or to anything inside an agent sandbox, which cannot see `BOOTSTRAP_HOME` (tested).
- Each change (set, replace or remove a key, or settings) needs a human session, CSRF and the browser checks, and a passkey assertion over that exact change. Refused in AGENT_FIRST and when the server process carries an agent-session marker. Audited without values (`web.provider.key.set`, `web.provider.key.removed`, `web.provider.settings` with paths and non-secret before and after values).
- Settings: a closed list written to the global config (`$BOOTSTRAP_HOME/config.json`, rewritten 0600), validated against the config schema: provider order, default agent provider, concurrency limits, project budget, Ollama host (https, or http to loopback), agent model and per-mission budget. Security settings (sandbox, approver mode, `bwrapPath`, trusted channels), commands, `apiKeyEnv` and remote base URLs are not editable from the web UI.

### Usage

`GET /usage` reports tokens (input, output, cache read and write) and money from the ResourceManager usage ledger, per day, provider, project, task, mission or model, with the project budget and per-mission caps against actuals and alerts at 80 % and 100 %. Money is split into the cost a provider reported and Bootstrap's estimate from reported tokens and configured pricing; anything not reported is null, never zero. Read-only, bearer or session.

### Threat model

In scope: another web page in the user's browser (CSRF, cross-origin reads, DNS rebinding), another local account, a stolen or replayed session cookie or step-up, a tampered approval record, an agent running in a Bootstrap mission sandbox, an agent session trying to obtain web authority, and a browser page that shows one decision while signing another.

What it protects:
- A sandboxed agent cannot reach the serve port (own network namespace, tested), cannot read the token, the web store or stored provider keys, and cannot obtain an enrollment code (CLI refuses agent sessions).
- Nothing is decided, started or changed without a human session; nothing is approved, and no provider key or setting changes, without user verification on an enrolled authenticator over exactly that change.
- A confirmation for one approval, decision, expiry, number of uses, reason, provider, key or setting is useless for any other; it is single use and expires in 2 minutes.
- Cross-site requests fail on the exact Origin, `Sec-Fetch-Site`, the intent header, `SameSite=Strict` and the CSRF token; DNS rebinding fails on the Host check.
- The read-only token never writes, even if leaked.
- In daemon mode, the user account cannot mint a grant without an enrolled passkey and cannot enroll one without the daemon's passphrase.

### Residual risks

- In-process mode: the local web store is writable by any process running unconfined as the user (an AGENT_FIRST session, malware). Such a process can add its own public key and sign in, as it can already read the approval keys. Only daemon mode moves the passkeys out of reach.
- Provider keys are plaintext in a 0600 file readable by any process running as the user, like environment variables or the agent CLIs' credential files. The passkey step-up on provider changes protects against a hijacked browser session or a forged request, not against same-user malware, which can edit the file directly, in daemon mode too (the daemon does not hold provider keys).
- Sessions, step-ups and the sign-in limiter are in memory: a restart ends every session and also resets the limiter.
- On plain `http://localhost` the cookies are not `Secure` (browsers treat localhost as a secure context, but the flag is only set with `secureCookies` behind HTTPS).
- The TOTP secret stays in the user's local web store even in daemon mode; a TOTP session cannot decide or change providers, but it can start, message and cancel missions.
- Daemon calls are synchronous: a slow daemon briefly blocks the serve process (bounded by the client timeout).
- `GET /auth/status` is public: it reveals whether passkeys are enrolled, how many, the mode and whether TOTP is on.
- No `Last-Event-ID` replay of audit events; mission output resumes with `after=` only.
- A compromised browser, terminal or account defeats the scheme: a passkey with user verification stops silent use, but a page the user trusts can still ask for a confirmation the user approves without reading.
- The Vite dev proxy is a development convenience: the browser talks to the dev origin, which must stay in the allowed origins and run on loopback.
- Usage figures are only as complete as providers report them; ledger rows from before cycle 2.15 carry no mission id, cache tokens or reported cost. Settings written to the global config can be overridden by a trusted project config (the page shows the effective value).
- Agent questions are not supported (see Design); a follow-up runs as a new mission after the previous one ended.

### Configuration and CLI

- Global config only: `security.web.decisions` (default true; false turns web decisions off and removes the `web-webauthn` channel), `security.web.rpId` (default `localhost`), `security.web.origins` (loopback origins), `security.web.secureCookies`.
- `bootstrap serve [--origin URL[,URL]]`, `bootstrap web enroll [--ttl MINUTES]`, `bootstrap web status`, `bootstrap web credentials list|revoke ID`, `bootstrap web totp enable|disable`, `bootstrap web sessions revoke`. Daemon mode: `bootstrap-approverd serve --rp-id ID --origin URL`.
- Tests: `tests/integration/web-auth.test.mjs`, `web-daemon.test.mjs`, `web-events.test.mjs`, `web-missions.test.mjs`, `web-providers-usage.test.mjs`, `tests/unit/webauthn.test.mjs`, `tests/unit/provider-secrets.test.mjs` (software authenticator, `tests/fixtures/soft-authenticator.mjs`; no browser, no live provider).

## Security configuration reference

All keys are read from the global configuration (`~/.bootstrap/config.json`) only; a project file cannot set them.

| Key | Default | Effect |
|---|---|---|
| `security.agentSandbox` | `"required"` | `"disabled-unsafe"` removes the whole boundary for every provider; audited; never automatic. |
| `security.egress.allow.<providerId>` | none | Extra host names (exact or `*.suffix`) the provider may reach through the proxy, port 443 only. |
| `security.agentEnvPassthrough` | none | Extra variable names (or `PREFIX*`) passed to agents. The never-pass list always wins. |
| `security.validationEnvPassthrough` | none | Extra variable names passed to sandboxed quality gates and tests. |
| `security.sensitiveWorkspacePaths` | none | Extra workspace paths whose change forces REVIEW. |
| `security.sandbox.bwrapPath` | unset (`/usr/bin/bwrap`) | Dedicated bubblewrap for providers that nest their own sandbox (Codex). Global only; must be root-owned, not group/other-writable, not a link, else fail closed. See "Codex nested sandbox (dedicated AppArmor profile)". |
| `security.sandboxExtraWritable` | none | Extra writable paths inside the sandbox. Intended for tests; every entry widens the boundary. |
| `security.allowAgentPermissionBypass` | `false` | Allows provider native modes that disable the CLI's own protections. |
| `providers.ai.<id>.baseUrl`, `apiKeyEnv`, `research.*` destinations | defaults | Global config only; ignored in project files (N-01). |
| `BOOTSTRAP_LOCK_DIR` (environment) | `/tmp/bootstrap-locks-<uid>` | Location of the inter-process workspace locks; must be a directory owned by the user. |
| `resources.workspaceWaitMs` | `900000` | Maximum wait for a workspace held by another writing mission, then CONFLICT. |

## Protected stores

- Approval records are HMAC-signed with a key in `<BOOTSTRAP_HOME>/keys/approval.key` (mode 0600, outside the project, invisible inside the agent sandbox). Edits by a process without the key are detected and the records are not honored.
- Audit entries are HMAC-signed with `<BOOTSTRAP_HOME>/keys/audit.key`.
- The hook also blocks edits to the protected directory, the Bootstrap home and the legacy workspace locations, for sessions not confined by the sandbox.

## Secrets

- Redaction (`runtime/security/secret-redaction.mjs`) covers private keys, Anthropic, OpenAI, Google, GitHub, AWS, Slack and Stripe key formats, JWTs, bearer tokens, credential assignments, URL passwords, sensitive field names, and values of secret-named environment variables. It is applied to audit records, logs, reports, CLI output, AI prompts and agent outputs.
- Secret files (.env, keys, credentials, .npmrc, .netrc) are excluded from AI context by the context manager.
- A `secrets` validation check fails any task output containing secret patterns.
- Pattern-based detection cannot catch every secret format.
- Provider API keys entered in the web UI are stored write-only in `$BOOTSTRAP_HOME/secrets/providers.json` (0600); see "Provider keys and settings from the web UI".

## Defaults

- Discovery, inspection, install preview and migration preview are read-only.
- Nothing is committed, pushed, merged, deleted, migrated, deployed or sent externally without an approval.
- Worktrees are created for isolated tasks but never merged automatically.
