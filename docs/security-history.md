# Security and development history

How the security model, and the rest of the project, reached their current state before the first public release (0.1.0). Development went through internal cycles and audits that were never published; the ids below (cycles 2.x, audit findings such as A411-05, mutant ids) refer to those internal records. The current behavior is described in [Security](security.md).

The security sections come first, in chronological order; the history of the implementation status, of the web UI design and of the workflows follows at the end. Sections are in chronological order. Each one records what a cycle changed at the time; a later section can refine or replace an earlier one. Test file names are those of the repository at the time and still exist unless stated otherwise.

## Early boundary tests (V-01 to V-09, H1, H5, M2, M4)

The first hostile-agent suite, `tests/security/remediation.test.mjs` with `tests/fixtures/hostile-agent-2.mjs`, names its tests after the findings of the first internal review of the agent boundary:

- V-01: code planted for a human-configured quality gate, and a detected `npm test`, cannot read the key or approvals, cannot write the host or the workspace, and run with `sandboxed: true`.
- V-02: Docker socket, system bus, X11, a host abstract socket, a host localhost port, a host Unix socket, direct outbound TCP and DNS are denied; the proxy refuses loopback, `localhost`, private addresses, unlisted hosts, other ports and plain HTTP; without declared egress there is no proxy and still no network.
- V-03, V-05: the user's real provider directories and home credentials are unreachable; the private home is writable and then removed.
- V-06: the agent sees only allowlisted variable names.
- V-04: executable configuration changes force `REVIEW`.
- H1: ten write techniques from a read-only review (direct, create, hidden, ignored, nested, subprocess, symlink, delete, rename, chmod, through a planted symlink) are denied and the manifest is unchanged.
- H5: two writers on one non-git workspace are serialized with correct attribution; worktree missions run in parallel, cannot write into each other or the main workspace, cannot consume each other's task-bound approval, and cancelling one mission leaves the others unaffected.
- V-07: relocation refuses symbolic links and hard links planted in the legacy workspace layout.
- V-08: approval fields with control characters are refused; the prompt quotes requester text under fixed labels.
- V-09: an unbound human approval cannot be consumed through the agent broker; a task-bound one can, once.
- M2: "`<path>` exists" criteria are verified by KELVYRON, not taken from the agent claim.
- M3 and V-07: provider session state kept for continuation is copied without links or special files and stays outside the sandbox.
- M4: missions interrupted before execution (`VALIDATED` or `AUTHORIZED` with a dead owner) are recovered, not left blocking.

## Remediation cycle 2 (independent audit findings N-01 to N-11)

1. **Configuration trust (N-01).** A project config file that changed since the human last trusted it has no effect at all (only `security.protectedBranches` additions survive, since they only add protection). Keys that choose a network destination or the host variable a credential is read from (`providers.ai.<id>.baseUrl`, `apiKeyEnv`, `baseUrlLocked`, `research.searchProvider`, `research.searxngUrl`, `research.braveApiKeyEnv`) are honored only from the global config, even in a trusted project file; `kelvyron config set` refuses them. Before attaching a credential, providers validate the destination (https, or http only to loopback; no userinfo, query or fragment) and the variable name. Redirects are never followed.
2. **Human approval (N-05).** Terminal checks and environment markers prove nothing: an unconfined agent can unset markers and fake a terminal with `script`. Every protected decision (grant, reject, revoke, review, config trust, relocate, knowledge verify) now requires the approver passphrase, set with `kelvyron approval passphrase`, stored as a scrypt hash in `<KELVYRON_HOME>/keys/approver.json`, read from the controlling terminal without echo, never from arguments, input pipes or the environment, and locked for 15 minutes after 5 wrong attempts. In AGENT_FIRST mode, or while the project config is untrusted, SENSITIVE, DESTRUCTIVE and EXTERNAL approvals cannot be granted at all.
3. **Inter-process workspace lock (N-04).** One writing mission per workspace across every KELVYRON process of the user, whatever its `KELVYRON_HOME`: an O_EXCL lock file in `/tmp/bootstrap-locks-<uid>` (0700, owner verified, links refused), keyed by the workspace's real path, owned by pid plus process start time plus nonce. Stale locks (dead owner, reused pid) are reclaimed under a second exclusive guard; only the owner releases. A per-task lock prevents duplicate execution of one task across processes. This lock only coordinates processes that share the lock directory (same user, same `/tmp`, same `KELVYRON_LOCK_DIR`); Cycle 2.15 added a workspace-resident writer lock for the rest.
4. **Structural socket isolation (N-02).** `/var`, `/srv`, `/mnt`, `/media`, `/opt`, `/home` and `/snap` are replaced by empty private mounts (in addition to `/tmp`, `/run` and the user home); PATH directories inside them are bound back read-only. The remaining system trees and every bound tree (toolchain, project root, workspace) are scanned for sockets at each sandbox build, without cache; each is covered with `/dev/null`; a scan that cannot complete refuses the build.
5. **Workspace integrity (N-03).** Dependency and build trees are compared by size, mtime, ctime and inode (ctime cannot be set from user space), so a same-size rewrite with a restored mtime is detected. Changes in dependency and build trees, lockfiles, tool configuration, `tsconfig`, scripts (`scripts/`, `bin/`, `*.sh` and similar), `.env` files, shell startup files, any file made executable, links, hard links, special files, and an incomplete manifest all force human review.
6. **Interactive sessions (N-06).** `kelvyron mission interactive` uses `MissionService.runInteractive`: authorization, the shared boundary, workspace lock, manifest before and after, sensitive-change review, asynchronous spawn so the broker and egress proxy stay served, a supervisor that ends the session when either stops answering (`SUPERVISION_LOST`), cancellation of the whole process tree, and cleanup on every path. Interactive sessions are refused when the sandbox is disabled.
7. **Codex credentials (N-07).** The Codex `auth.json` copy no longer contains the refresh token: the field is kept with an empty string value (Codex requires it to parse the file, see "Codex ChatGPT login inside the sandbox"); the access token must be valid for at least 10 minutes (JWT expiry), and `last_refresh` is set so the CLI does not try to refresh. Verified live on 2026-12-13 with codex-cli 0.177.3 and a ChatGPT login.
8. **Audit integrity (N-08).** With an audit key, a log with entries must have a valid head record; the head freezes the number of legacy unsigned entries, and no unsigned entry may follow a signed one. A signing key that disappeared while data signed with it exists is not regenerated: the runtime refuses to start until the key is restored or the data is moved aside explicitly.
9. **Destination addresses (N-09).** Allow-list parsing: IPv4 public unicast only; IPv6 global unicast `2000::/3` only, minus Teredo, ORCHID, documentation and 6to4; mapped, compatible and NAT64 forms and zone identifiers are refused. The proxy connects to the address it validated.
10. **Worktrees (N-10).** `.kelvyron/worktrees` is created at init (and therefore mounted read-only in main-workspace missions); worktree creation refuses any component that is a symbolic link or not owned by the user, an existing target, and a result whose real path differs.
11. **One environment policy (N-11).** `security.validationEnvPassthrough` and `security.agentEnvPassthrough` go through the same filter; the never-pass list always wins.

Tests: `tests/security/remediation-c2.test.mjs` (20 tests: reproductions of the audit proofs of concept, multi-process lock races, real sandbox socket and environment probes, fake terminals through `script`).

## Cycle 2 audit follow-up (C2-01 to C2-03)

- C2-01: in the legacy workspace layout the project config has no human trust record and can come from a cloned repository, so its executable keys (`providers.agents.*.command`, `commandArgs`, `args`, `env`, `qualityGates.gates`) are always ignored with a warning. Set them in the global config, or migrate with `kelvyron update`. Test: `tests/security/audit-c2-fixes.test.mjs`.
- C2-02: web research uses the egress proxy address policy (`forbiddenAddress`), and its default fetch checks the addresses at connect time through its DNS lookup, so the address checked is the address connected to.
- C2-03: before each append the audit log compares the file with its head record. A mismatch, a missing head with signed entries, or an invalid head is latched into the signed head, so later normal writes keep `verify()` invalid. Residual: deleting both the log and its head together is not detectable without an external anchor.

## Cycle 2.2 (audit 4.1 findings C41-01 to C41-06)

**Configuration trust levels.** `internal` (built-in defaults), `user` (the global config in `KELVYRON_HOME`), `trusted` project (protected layout, digest trusted by a human with `kelvyron config trust` and the passphrase, or a file that `kelvyron init` itself created), and `untrusted` project (everything else). Trust is never inferred from the presence of a `state/` folder in the workspace, of the workspace `config.json`, from the layout, a name, a schema version or a successful init.

- An untrusted protected-layout file is ignored entirely, except `security.protectedBranches` (unchanged).
- A workspace-layout (legacy) file can never be trusted. Only an allowlist is read from it: `configVersion`, `mode`, `storage.backend`, `companyOs`, `resources` (except `budgetUsd`), `security.protectedBranches`, and the provider selection keys `providers.agents.order`, `default`, `assignments`, `fallback` (names only). Everything else, including every provider definition, `providers.agents.custom`, commands, arguments, `versionArgs`, environment, quality gates, permission modes, research and interaction settings, and any key added in the future, is dropped with a warning (C41-01). Legacy projects are also treated as untrusted by `approval grant`: SENSITIVE, DESTRUCTIVE and EXTERNAL grants require `kelvyron security relocate` first.
- `kelvyron init` (with or without `--yes`) trusts only a config file it creates itself. A file that existed before keeps its trust state and stays untrusted until `kelvyron config trust`; init prints a warning and records `config.untrusted_at_init` (C41-02). `config trust` binds the decision to the digest of the bytes shown to the human: if the file changes during the prompt, nothing is trusted. `update` and `security relocate` never trust a file.
- An unreadable or schema-invalid untrusted project file is ignored with a warning instead of making every command fail (C41-06). Sanitization warnings are printed on every command; they are not written to the audit log (only `config.untrusted_at_init` is), to avoid one audit entry per command.

**Audit anti-rollback (C41-03).** The signed audit state (log identity, monotonic sequence number, entry count, last hash, byte size, legacy count, incidents, latched violation) is stored in two places: `head.json` next to the log, and an anchor in `<KELVYRON_HOME>/audit-anchors/<projectId>.json`, outside the audit directory. The anchor is authoritative. Its MAC covers the project identity, so a log and head copied from another project do not verify. Restoring an older head with the matching log prefix, deleting the log and its head together, or restoring the pre-violation state to clear a latched violation, all fail against the anchor. A violation stays latched in the anchor.

What this does and does not protect: the anchor stops sandboxed agents (they cannot see `KELVYRON_HOME`) and any rollback limited to the audit directory, including a workspace-layout log that agents can write. It does not stop an unconfined process running as the same OS user, which can rewrite the anchor as well (residual C2-04): there is no hardware-backed or external append-only anchor. The anchor is used by the runtime; `AuditLog` built without the `anchor` option (library use, tools) keeps the head-only behavior and its rollback limitation.

**Crash consistency (C41-05).** Each append writes the intended next state as `pending` in the anchor, then appends and fsyncs the entry, then writes the head, then commits the anchor. After a crash the next writer, under the lock: completes the append when the entry is on disk and its MAC matches the pending hash; drops the pending state when nothing was written; trims a torn partial line when the file is otherwise exactly the committed state. Each recovery is recorded as `audit.recovered`. Any other mismatch during a pending append is a violation. `audit verify` reports a recoverable state as `pendingRecovery` without changing anything.

**Recovery procedure.** `kelvyron audit acknowledge --reason TEXT` (SENSITIVE, interactive terminal and approver passphrase) acknowledges a recorded violation. The incident (problem, reason, approver, previous and current state) is kept in the signed state and written to the log as `audit.integrity_acknowledged`; `audit verify` then reports `acknowledgedIncidents`. Lost entries are not restored and are not claimed to be. When the log no longer chains, it is renamed to `audit.jsonl.incident-<time>` (never deleted) and a new segment starts.

**Research transport (C41-04, C41-06).** Research requests use a dedicated HTTP agent with no proxy, so `NODE_USE_ENV_PROXY` with `HTTP_PROXY`/`HTTPS_PROXY` cannot route them around the connect-time address check. Research always connects directly to the address its lookup validated. The shared address policy now also refuses the IANA special-purpose IPv6 ranges that are not globally reachable: `3fff::/20` (documentation), `2001:2::/48` (benchmarking) and `5f00::/16` (SRv6). `192.31.196.0/24`, `192.52.193.0/24` and `192.175.48.0/24` (AS112, AMT) are registered as globally reachable and stay allowed.

Tests: `tests/security/remediation-c22.test.mjs` (18 tests).

## Cycle 2.3 (audit 4.2 findings A42-01 to A42-04, A42-10)

- A42-01: `security relocate` never copies `governance/config-integrity.json` from the workspace into the protected store (a repository could ship its own trust record). The original is still moved to the backup. After relocation the config stays untrusted until `kelvyron config trust`.
- A42-02: commands that rewrite the project config (`config set`, `storage migrate`, `mode`, `init`) read the file once, decide trust from those same bytes, and trust the digest of the bytes they write, computed from the buffer. A file swapped in by a concurrent writer at any point is never trusted.
- A42-03: an empty or unparseable lock file older than 2 seconds (left by a process killed between creating and writing it) is treated as stale.
- A42-04: an unreadable project config no longer crashes commands; it is untrusted and ignored with a warning.
- A42-10: `KELVYRON_HOME/keys` and `KELVYRON_HOME/audit-anchors` are set to 0700.
- Not changed in this cycle: A42-05 (a legacy repository can ship unsigned audit history, reported by `audit verify` as `unauthenticatedLegacyEntries`), A42-06 (deleting the entry written during a crash window is recorded as `drop-pending`), A42-08, A42-09.

Tests: `tests/security/remediation-c23.test.mjs` (5 tests, including a real-terminal relocation with the passphrase).

## Cycle 2.4 (audit 4.3 findings A43-01 to A43-05)

- A43-01: every parse of the project config and every trust decision use one read of the file (`readProjectConfigOnce`): the digest compared with the trust record is the digest of the bytes that are parsed. A file flipped between trusted and malicious content can no longer be parsed from one version and trusted from the other. Defense in depth: inside a writable-workspace sandbox, `.kelvyron` is a mount point (cannot be renamed away) and `.kelvyron/config.json` is read-only.
- A43-02: lock files are created with their content in one atomic step (temp file and hard link), so they are never empty. A lock is broken only when its owner process is gone (pid and start time), never because the owner is slow, and only under an exclusive reaper guard after re-reading it. The workspace lock uses the same creation.
- A43-03: a project config that is not a regular file (FIFO, device) is refused without blocking.
- A43-04: an invalid trust record makes the config untrusted instead of failing every command.
- A43-05: `KELVYRON_HOME` and `KELVYRON_HOME/keys` are set to 0700 on every start.

Tests: `tests/security/remediation-c24.test.mjs` (7 tests). `tests/security/agent-boundary.test.mjs` test 5 now accepts that the planted config write is blocked (stricter than before).

## Cycle 2.5 (audit 4.4 findings A44-01, A44-03, A44-04, A44-05, A44-06)

- A44-01: the installer inspection and `config trust` (the project config in the workspace folder) and the migration version detection (`.bootstrap/config.json`) read the file through the same regular-file reader as the config loader: opened without blocking, refused when it is not a regular file, capped at 4 MiB.
- A44-03: the protected trust record is read the same way (64 KiB cap); a FIFO or oversized record makes the config untrusted.
- A44-04: loading the signing key also repairs existing key files to 0600 and `projects/` to 0700. Key contents are not read for this.
- A44-05: reaper guards are removed by an atomic claim (rename to a private name), then a content check; a guard that changed in between is put back. Each guard carries a random nonce, so a reaper never removes a guard it does not own.
- A44-06: the stale-lock contention test also plants a dead reaper guard, the slow-holder test no longer depends on a newer helper, and a new test checks that a lock file is never observed empty under contention. Whether these tests fail on the cycle 2.3 code was not re-verified.
- Tests no longer write to the real `~/.kelvyron`: the test helpers set a disposable `KELVYRON_HOME` when none is given.

## Cycle 2.6 (audit 4.5 findings A45-01 to A45-05)

- A45-01: every read of a workspace-controlled file by the installer, the migration (preview, backup, task import), conflict detection, verification, uninstall and rollback goes through one bounded regular-file reader (`readWorkspaceText` and `readWorkspaceJson` in `runtime/core/util/fs.mjs`). A FIFO, device or directory is reported or refused; nothing blocks.
- A45-02: the size cap is enforced during the read itself. A file that grows after the size check, or a file whose reported size is wrong (such as `/proc` files), is refused once the cap is passed.
- A45-03: key and directory permission repair opens each path with `O_NOFOLLOW` and changes it through its descriptor, only for files and directories owned by the current user, and never for a key file with more than one hard link. The signing key itself must be a private regular file of this user (no symbolic link, single link, no group or other access); otherwise it is refused (INTEGRITY) instead of being used. An existing hard-linked signing key therefore now fails closed.
- A45-04: a reaper removes a stale lock or guard only through an atomic claim (rename) and a content check. If the claimed file is not the one observed it is linked back; if a newer file took the name meanwhile, the claimed one is moved aside to a `.orphan` file rather than destroyed. Its owner then fails its release check instead of deleting someone else's lock. This narrow window is a documented residual, not a full mutual-exclusion guarantee.
- A45-05: `tests/security/remediation-c26.test.mjs` adds one test per finding. Each was checked against a disposable copy of the code with the corresponding protection removed: every mutant fails exactly its target test.
- Not changed: A45-06 (the trust record follows symbolic links, duplicate JSON keys take the last value, and the record is not bound to the project id). Exploiting it requires write access to `KELVYRON_HOME`, which is outside the threat model of that audit: a sandboxed agent cannot see `KELVYRON_HOME`, and a process that can write it can already read the keys.

## Cycle 2.7 (audit 4.6 findings A46-01 to A46-08)

- A46-02 (HIGH): `update --rollback` no longer trusts the backup record. The backup id must be a plain name, the backup is looked up in the protected directory first, and only the fixed migration files (`.bootstrap/config.json`, `.bootstrap/tasks.json`) can be restored, always inside the project root. Any other entry refuses the whole rollback before approval is checked.
- A46-01 (MEDIUM): the install manifest and installer and migration backups now live in the protected base under `KELVYRON_HOME`, out of reach of the repository and of sandboxed agents. A manifest or backup left in the workspace by an older version is still read, as a fallback only. Every path taken from a manifest or backup record goes through `confinedPath`: it must be relative, without `..`, and without any symbolic link component. Uninstall, verify and rollback skip and report any other entry.
- A46-03: `readJson` itself now uses the bounded regular-file reader, so every JSON read (workflows, agent definitions, manifests, state) refuses FIFOs and devices. README and manifest reads in discovery, the detectors, the context manager and the signed-data probe use it too.
- A46-04: `keys/` must be a real directory owned by the current user, otherwise keys are refused (INTEGRITY). The approver record is read with the bounded reader.
- A46-05: the bounded reader starts from the reported size and grows only while data keeps coming, instead of allocating the cap on every read.
- A46-06: temp files left by lock creators that died are swept when the lock is next created (Linux only, where process liveness is known).
- A46-07: an unreadable `CLAUDE.md` is no longer reported as evidence of an installation of the former orchestrator v2 (see [Migration](migration.md)).
- A46-08: `tests/security/remediation-c27.test.mjs` adds 9 tests (the last one: concurrent first starts create exactly one signing key; the first suite run showed that a rename-based creation let processes end up with different keys). 15 mutants were checked: the 6 survivors of audit 4.6 (K01, K08, K12, K13, K14, K15) and 9 new ones, one per Cycle 2.7 protection. All 15 are killed.
- Behaviour change: existing installs keep their workspace manifest until the next install, which writes the protected one. A symbolic-link `keys/` directory now stops KELVYRON instead of being followed.

## Cycle 2.8 (audit 4.7 findings A47-01 to A47-12)

- A47-01 (MEDIUM): files that a sandboxed agent writes into its exchange directory (the Codex last message, events, outputs) are read on the host with `readUntrustedText`: `O_NOFOLLOW`, regular file only, bounded, never blocking. A link to a host file reads as empty. Mission event logs use the same reader.
- A47-02: uninstall, rollback and repair use only the protected install manifest. A manifest found in the workspace is shown by inspect and preview for information, and uninstall refuses with a message telling to reinstall first.
- A47-03: `Installer.rollback()` now requires the same approval as uninstall.
- A47-04: writes and deletions driven by a manifest or backup record go through `confinedWrite` and `confinedUnlink`, which re-check that the resolved parent directory is inside the root right before and right after the operation. This narrows the check-to-use window; without `openat`-style calls in Node it cannot be closed completely (documented residual for a concurrent same-user or sandboxed writer during a human-approved uninstall or rollback).
- A47-05: migration rollback validates everything before the approval check and before any write: plain backup id, files limited to the migration set, a valid and existing state checkpoint, readable backup contents. The approval target now includes the backup id (`workspace:<root>:rollback:<backupId>`). The checkpoint is restored, then the files, then an audit record lists them.
- A47-06: `confinedPath` resolves its root and checks every component below it; the workspace backup fallback is anchored at the project root, so a symbolic-link `.kelvyron/backups` is refused.
- A47-07: a signing key left with a second link by a creator killed between link and unlink heals on the next start: the dead creator's temp file is removed when it is the very same file. Any other second link still fails closed.
- A47-08: the audit log is refused (INTEGRITY) when it is a FIFO, socket, device or link, instead of blocking an open.
- A47-09: the approver record is read with `O_NOFOLLOW`.
- A47-10: an over-long Unix socket path (long TMPDIR) now fails with an explicit message instead of `listen EINVAL`.
- A47-12: the signed-data probe reads only the head of the audit log, whatever its size.
- Tests: `tests/security/remediation-c28.test.mjs` adds 11 tests. Mutation check: the 7 real survivors of audit 4.7 (X01, X09, X10, X11, X12, X20, X21) and 8 new mutants, one per Cycle 2.8 protection: 14 of 15 killed. The survivor removes the append-time FIFO check of the audit log, which the read-time check before it still enforces (redundant control). The A47-04 parent re-check has no dedicated mutant test, because `confinedPath` already refuses a link present at check time; only a true race exercises it.
- Behaviour change: the migration rollback approval is now bound to the backup id; an older workspace install manifest must be replaced by reinstalling before uninstall.
- Also merged in this cycle: the read-only local HTTP API (`kelvyron serve`, `runtime/api/server.mjs`, `tests/integration/api-server.test.mjs`), see `docs/frontend-api-contract.md`. It has not yet been independently audited.

## Cycle 2.9 (audit 4.8 findings A48-01 to A48-13)

- A48-01 (HIGH): session state saved for continuations is taken only from a declared directory reached from the private home without any symbolic link in any component (`confinedStateDir`), and each file is opened with `O_NOFOLLOW` and checked on its descriptor. An agent pointing `.claude` or `.codex` at a host directory gets nothing saved. Restore uses the same check on the protected store.
- A48-04: migration rollback checks every destination (regular file or absent) before anything changes. It then takes a safety checkpoint and keeps the previous file contents; if any step fails, the files and the state are put back and `migration.rollback_failed` is recorded in the audit log.
- A48-05: `confinedWrite` writes through a temp file whose inode is remembered; when the post-check finds that the write landed outside the root, exactly that file is removed and the operation fails. The window is narrowed and an escaped write no longer stays; Node still has no `openat`, so a residual race remains documented.
- A48-02: the local API cuts slow clients: timeouts are checked every 500 ms, idle sockets are destroyed after 5 s, and a client error now destroys the socket instead of waiting for the client to close (the cause of the slowloris: `end()` kept every slot taken).
- A48-03: the Vite dev proxy listens on 127.0.0.1, strips any incoming Authorization header, and adds the token only to requests the browser marks `Sec-Fetch-Site: same-origin`. A local process can forge that header: the dev server must not run on a machine shared with other users.
- A48-06: the API token file is written only once the port is bound.
- A48-07: `--allow-remote` is removed; the API is loopback only.
- A48-11: `Installer.rollback()` requires its own approval (`install.rollback`).
- Cursor signatures and bodies must use the canonical base64url spelling (a second accepted spelling of the same cursor was found while merging the pagination work).
- Not changed: A48-08 (synchronous handler, the in-flight cap is mostly unreachable), A48-09 (the API may create keys on a fresh home, exposes the workspace path, unauthenticated `/health`), A48-10 (the agent-session refusal relies on environment markers), A48-12 (`O_NOFOLLOW` covers the last component; parent links in the exchange directory remain a documented limitation where the exchange directory is created by KELVYRON).
- Mutation check (15 mutants: one per Cycle 2.9 protection plus the audit 4.8 survivors M11, M14, M17, M21, M25 and the cursor canonicality): 12 killed. The 3 survivors remove a control that another control already enforces: the `O_NOFOLLOW` copy (the lstat walk already skips links), the rollback destination pre-check (the bounded reader already refuses a directory with the same message), and the `readHead` file-type check (a FIFO opened non-blocking already reads as empty on Linux).
- Tests: `tests/security/remediation-c29.test.mjs` adds 8 tests; `tests/integration/api-pagination.test.mjs` covers the non-canonical cursor. Existing test changed: `tests/integration/api-server.test.mjs` now expects the loopback-only refusal message (the `--allow-remote` option no longer exists).
- Also merged before this cycle: API pagination (`{ items, page }` envelope, signed cursors, `/attention`), the cross-cutting task view endpoints (`/tasks/{id}`, `/tasks/{id}/history`, `/tasks/graph`) and the corresponding frontend views. Not yet independently audited.

## Cycle 2.10 (audit 4.9 findings A49-01 to A49-09)

- A49-01 (MEDIUM, A48-05 was not fixed): `confinedWrite` and `confinedUnlink` now change into the target's parent directory, check that the directory they are pinned to resolves inside the root (asking the kernel, not Node's cached cwd), and then use only bare names relative to it. A later swap of the path for a link cannot redirect the operation, because the working directory stays on the inode that was checked; the check runs again afterwards in case that directory itself was moved out. Only the file this call created is ever removed (by name in the pinned directory, and only if it is still that inode), so nothing that already sits outside is replaced or deleted, and a failed rename no longer leaks its temp file. A parent that cannot be resolved is a refusal, not a pass. Residuals: `ensureDir` can still create empty directories through a swapped link before the pin, and a directory moved out of the root between the post-check and the return is not detected.
- A49-04: a confined write keeps the permission bits of the regular file it replaces (it goes through a new inode); a new file still gets 0644 unless a mode is given.
- A49-03: migration rollback takes a test-only `writeFile` seam, and the regression test now fails the second write, so the file revert is exercised. The audit record reports what was actually put back: `reverted`, `revertFailed` and `stateReverted`.
- A49-02: only a token holder keeps an API connection open; every unauthenticated response carries `Connection: close`. Past 64 connections, a new connection evicts the oldest one that has not presented the token instead of being refused (hard cap 256, for file descriptors). A local client without the token can no longer lock the token holder out with keep-alive requests. It can still compete for the window between connect and first request.
- A49-08: `kelvyron serve` refuses unknown options (exit 2) instead of ignoring them.
- Read-only command classification: only subcommands that cannot write are read-only (`kelvyron task list|show`, `mission list|show`, and so on; `kelvyron task ...` used to cover `task create`, `task due`, `mission continue` and other writes). A command line that chains, pipes, redirects or substitutes is never read-only, `find` with `-delete` or `-exec` is a write, and `git branch NAME` is a write.
- Mutation coverage: the audit 4.9 coverage gaps N04 (restore through a linked intermediate directory), N06 (file revert), N23 (dependency walk cap), N24 (connection slots) and N25 (`readHead` on a device) now each have a test. Targeted mutation check on 11 mutants of the Cycle 2.10 protections: 11 killed.
- Not changed: A49-06 (the Origin check compares host names only; a token is still required), A49-07 (session-state copy walks path strings below the confined root), A49-09 (cursors live as long as the server process), and A48-08, A48-09, A48-10, A48-12.
- Tests: `tests/security/remediation-c210.test.mjs` adds 10 tests, including a 3 second race against a process that flips the parent directory. Existing test changed: the A48-05 test in `remediation-c29.test.mjs` now also accepts the new refusal message ("removed or replaced"); its assertion that nothing is left outside the root is unchanged.
- Also merged in this cycle, not yet independently audited: task annotations (due dates, comments and decisions, per-criterion status, the blocked task to approval link; read-only in the API, written with `kelvyron task due|comment|criterion`) and the frontend control center (Workflow Designer, Dependency Explorer, Execution Center, Deliverables Center; read-only, with explicit "not available from this runtime yet" states where the API has no data).

## Cycle 2.11 (audit 4.10 findings A410-01 to A410-12)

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

## Cycle 2.12 (audit 4.11 findings A411-01 to A411-03, A411-06 to A411-08, A411-10)

- A411-01: every protected prompt (`humanApprover`: approval grant, reject and revoke, task review, config trust, security relocate, audit acknowledge, knowledge verify) goes through the terminal filter before it is printed. `kelvyron config trust` shows the config file with each control or invisible character written as `\u{HEX}` where it sits (`terminalVisible` in `runtime/core/util/terminal.mjs`), so an escape sequence that would erase a `curl ... | sh` line is shown as text next to that line instead of being run by the terminal or silently dropped. A lone carriage return is shown as `\u{d}`. Two tests drive `config trust` and `task review` under a real pseudo-terminal (util-linux `script`) with a synthetic, wrong passphrase: the hidden sequence is visible, no raw escape reaches the terminal, and nothing is trusted or accepted. They are skipped (SKIP, not PASS) where `script` is missing.
- A411-02: the remaining direct writes are filtered: the unknown command message, the `KELVYRON_DEBUG` stack (also redacted), every sandbox command output including text returned by the approval broker, the `run` progress lines, the changed file names after `mission interactive` (now quoted) and the serve log.
- A411-03: the unsafe set now also covers the soft hyphen U+00AD, U+034F, the Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, Khmer U+17B4 and U+17B5, U+180E, the deprecated format controls U+206A to U+206F, the interlinear annotation controls U+FFF9 to U+FFFB, the musical format controls U+1D173 to U+1D17A and the Unicode tag block U+E0000 to U+E007F. The pattern uses the `u` flag, so a tag character is one match; in JSON output it is written as its two `\u` surrogate escapes and round-trips. Approval request fields (target, environment, scope, reason, requester) refuse the same characters.
- A411-06: before the read-only check, quotes and backslashes are removed, so `git diff "--output=x"` and `'--output=x'` are seen as writes. `rg --pre-glob`, `--hostname-bin` and `--hyperlink-format` and git `--ext-diff` and `--textconv` are writes. A command with shell expansion (`$`) is never read-only. Such commands fall back to LOCAL_WRITE, which the agent guard gates like READ_ONLY (see A411-06 in the audit); unknown operations stay SENSITIVE.
- A411-07: the rollback messages are tested: "was reverted" when the revert succeeds, "was NOT fully reverted" with the file that was not restored, and "state restored: no" when the state revert fails.
- A411-08: the V-02 probe no longer depends on an inherited `CLAUDE_CONFIG_DIR`. The test creates its own host config directory in a location the sandbox can see, always asserts that the write is denied (the former "n/a" case is gone) and checks that nothing appeared on the host.
- A411-10: the rollback message finding is now listed under its audit 4.10 number, A410-10.
- Mutation check on 22 mutants (the audit 4.11 survivors B05, B06, B07, B08, B15, B16 and one per Cycle 2.12 protection): 22 killed.
- Not changed in the backend: the residuals listed for Cycle 2.11.
- Frontend (cycle 2.12 frontend, recorded in Cycle 2.13 after audit 4.12 finding A412-04): A411-04, A411-05 and A411-09 were fixed in the same cycle. A411-04: the Control center facets look keys up in a `Map` (`frontend/src/components/control/trace.ts`), so ids such as `__proto__` cannot reach the object prototype. A411-05: the layered graph layout (`frontend/src/utils/layered.ts`) caps edges, dummy nodes and crossing counts and handles self loops, duplicates and unusual ids without throwing or overflowing the stack. A411-09: links built from ids use `encodeURIComponent`. An `ErrorBoundary` wraps the Control center route and the AppShell outlet. Tests: `frontend/tests/a411-fixes.test.tsx`. Audit 4.12 verified these at runtime.
- Tests: `tests/security/remediation-c212.test.mjs` adds 14 tests. One existing test changed: V-02 in `tests/security/remediation.test.mjs` (A411-08), made stricter, not weaker.

## Cycle 2.13 (audit 4.12 findings A412-01 to A412-05)

- A412-02: shell commands are parsed before any protected rule is applied, not only before the read-only check (`classifyCommandAll` in `runtime/security/classification.mjs`). The parser splits the line on composition (`;`, `&`, `&&`, `|`, `||`, newline, subshells) and classifies the contents of `$(...)` and backticks as segments of their own. It resolves quotes, backslash escapes and `$'...'` quoting, drops environment assignments and shell keywords, unwraps `command`, `builtin`, `exec`, `env` (including `env -S`), `nice`, `nohup`, `time`, `sudo`, `doas`, `xargs`, `timeout`, `stdbuf`, `setsid`, `ionice`, `chroot`, `watch`, `eval` and `sh`/`bash`/`zsh -c`, reduces `/bin/rm`, `/usr/bin/git` or `./git` to the binary name, and skips git global options (`-C`, `-c`, `--git-dir`, `--work-tree`, `--namespace`, `-P`, `--no-pager`, `--exec-path` and the others) before the subcommand. A git alias given with `-c alias.x=...` is expanded. New rules: `git send-pack` is a push; `git reset ... --hard`, `git clean` with `-f` anywhere, `git checkout --` or `-f`, `git restore`, `git switch --discard-changes`, `git stash drop` and `clear`, `git branch --delete` or combined `-Df`, `find -delete` and the command run by `find -exec`, `-execdir`, `-ok` or `-okdir` are classified. Each segment is classified and the most severe class wins. The former raw-text rules still applied on top at this point, so parsing could only add protection (changed in Cycle 2.14, A413-04: they now run only on a line the parser cannot read).
- Fail closed: when the command word or a git subcommand comes from an expansion (`$VAR`, `$(...)`, a glob) or the line cannot be parsed (unterminated quote, unbalanced substitution), the segment is classified as `shell.unresolved` (DESTRUCTIVE) or, for git, as a push. An unknown wrapper option that might take an argument is read both ways and the more severe reading wins.
- The Claude Code guard hook (`integrations/claude-code/hooks/pretooluse-guard.mjs`) uses the same parser and computes the approval target from the canonical segment, so `git -C . push origin main` needs the same `branch:main` approval as `git push origin main`. A test runs the real hook in a fresh governed workspace on more than 160 forms (every form from the audit, wrappers, paths, git global options, composition, `find`, `xargs` and the fail-closed cases): all are blocked. Plain commands (`git status`, `npm test`, `ls -la`, `git add .`, `git checkout -b x` and others) stay allowed. No command is executed by these tests.
- Known limit, unchanged: a git alias stored in a config file, a script file or an interpreter (`node -e`, `python -c`) can still run anything. Outside a KELVYRON sandbox the hook remains a safety net, not a boundary.
- A412-01: the unsafe character set is built from Unicode properties: every control (Cc) except newline and tab, format (Cf), surrogate (Cs, so a lone surrogate half is caught), private use (Co), line and paragraph separator, default-ignorable code point (variation selectors U+FE00 to U+FE0F and U+E0100 to U+E01EF, Mongolian free variation selectors, Hangul fillers, U+034F, tags) and noncharacter, plus U+2800 (blank braille) and U+1D159. This covers the Arabic, Syriac, Kaithi, Egyptian and shorthand format controls named by the audit. It applies to `terminalText`, `terminalVisible`, `terminalJson` (every UTF-16 unit is escaped and round-trips) and the approval request fields. The `config trust` sentence now reads "Invisible, format and control characters (other than newline and tab) are shown as \u{HEX}", which is true for the whole set.
- A412-05 (residual A45-06, duplicate-key part): `config trust` prints, after the raw file, the effective executable settings as KELVYRON parses them: the command each quality gate would actually run and every `command`, `args`, `env`, `shell` or `script` value, with a warning that names duplicated keys (only the last one applies). This view also goes through `terminalVisible`. The symlink and project id parts of A45-06 are unchanged.
- A412-03: new tests kill the audit 4.12 survivors: the `run --workflow` progress line (X15), the `mission interactive` changed-file list (X10) and the serve log (X16) are each driven with hostile text through synthetic stand-ins that execute nothing, and U+034F (X26), U+115F and U+1160 (X05) and `rg --pre-glob` without `--pre` (X21) have direct tests.
- A412-04: the Cycle 2.12 section now records the frontend fixes A411-04, A411-05 and A411-09.
- Not changed: the residuals listed for Cycle 2.11. The frontend survivors G03, G05, G07, G08 and G12 belong to the frontend cycle.
- Mutation check on 28 mutants (one per Cycle 2.13 protection, plus equivalents of the audit 4.12 survivors X05, X10, X15, X16, X21 and X26): 27 killed. The survivor skips the git options that take an argument; it is equivalent, because an unknown git option is then read both ways and the push is still found.
- Tests: `tests/security/remediation-c213.test.mjs` adds 14 tests. No existing test was changed.

## Cycle 2.14 (known limitations A413-01 to A413-07, and a live campaign finding)

- A413-01: git configuration that comes from outside the command line fails closed. Any `GIT_*` variable set for a command (`GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT` with `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, `GIT_CONFIG`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_EXEC_PATH`, `GIT_SSH_COMMAND`, `GIT_SSH`, `GIT_DIR`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS` and every other one), whether as a prefix, through `env`, `sudo` or another wrapper, or through `export`/`declare`/`typeset`/`readonly`/`local` or a bare assignment earlier on the line, is classified `git.config.override` (EXTERNAL, the most protected class). Only identity, tracing and pathspec variables (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`, `GIT_TRACE*`, `GIT_TERMINAL_PROMPT` and similar) are exempt. `git --config-env`, `git --exec-path=DIR`, `git -c` with a value from an expansion and `git -c` with a key that names a program, hook directory, other config file or transport (`core.sshCommand`, `core.pager`, `core.editor`, `core.hooksPath`, `core.fsmonitor`, `include.*`, `credential.*`, `diff.*.textconv` and others, attached `-ckey=value` included) are overrides too. An inline `-c alias.*` is still expanded as before. A git subcommand that is not one of git's built-ins is now read as a push: it can only be an alias from a config file (the repository's own `.git/config` or the global one) or an external `git-<name>` program, and git never lets an alias replace a built-in.
- Defense in depth, considered: setting `GIT_CONFIG_NOSYSTEM` in the mission sandbox was not added. The system config is a host file bound read-only, so the agent cannot change it, and the sandbox already passes only allowlisted variables (no inherited `GIT_*`). Refusing `alias.*` inside the sandbox is covered by the rule above: an alias can only be reached through a non built-in subcommand, which needs an approval.
- A413-02: a direct call to a git program (`/usr/lib/git-core/git-push`, `git-send-pack`, `git-receive-pack`, `git-upload-pack`, `git-commit`, `git-reset`, any basename `git-<sub>`) is classified as `git <sub>`, with the same canonical segment and approval target.
- A413-03: the frontend `visibleText` (`frontend/src/utils/visible.ts`) uses the backend set: Cc except tab and newline, Cf, Cs (lone surrogates), Co, Zl, Zp, Default_Ignorable_Code_Point, noncharacters, U+2800, U+1D159 and the Hangul fillers. A vitest test compares it with the backend `TERMINAL_UNSAFE` on every code point from U+0000 to U+10FFFF.
- A413-04: the raw-text rules no longer run on a line the parser could read (they still run on an unparsable line, which is also `shell.unresolved`). The operands of data-only commands (`echo`, `printf`, `grep`, `rg` without `--pre`, `--pre-glob` or `--hostname-bin`, `cat`, `head`, `tail`, `wc`, `ls` and similar) are text, so `grep -rn "git push" docs` and `echo "rm -rf"` are allowed. `git <built-in> --help` and `-h`, alone, are allowed. Fail closed is kept: a shell that reads its commands from standard input (`echo "git push" | sh`, `bash -s`) is `shell.unresolved`, the word of a here-string (`bash <<< "git push"`) is classified as a command line, `xargs` gives its command an unknown last operand (`xargs git` is a git call with an unknown subcommand), and `git commit -m x --help` is still a commit.
- A413-05: new rules: `git reset --keep`/`--merge`, `git update-ref` (with `-d` or `--stdin`: `git.ref.delete`), `git branch -f`/`--force`/`-M`/`-C`, `git tag -d`/`--delete` and `-f`/`--force`, `git filter-branch`, `git replace`, `git prune`, `git gc --prune`, `git reflog expire`/`delete`, `git notes remove`/`prune`, `git checkout -B`, `git switch -C`, `git worktree prune`. New operations `git.history.rewrite` and `git.ref.delete` are DESTRUCTIVE. Push variants (`--force`, `--mirror`, `--delete`, `:branch`) were and stay `git.push`; `git receive-pack`, `upload-pack`, `upload-archive`, `http-push`, `http-backend`, `shell`, `daemon`, `instaweb`, `imap-send`, `request-pull`, `remote-*`, `credential*`, `difftool`, `mergetool` are read as a push. `git stash drop`/`clear` and `git worktree remove` (with or without `--force`) were already covered and are tested.
- A413-06: `env -S` is tested in every spelling, and the attached (`-S'git push'`) and clustered (`-iS 'git push'`) forms, which were skipped, are now split. The words after the string are its operands; a string with `$` or a backslash (env expands `${VAR}` and `\_`) is `shell.unresolved`.
- A413-07: the frontend tests get a 20 s per-test budget (`testTimeout` in `frontend/vite.config.ts`) and `findBy*`/`waitFor` wait up to 5 s (`asyncUtilTimeout` in `frontend/tests/setup.ts`). Under 24 busy processes on 16 cores, rendering tests took up to 4.3 s against the former 5 s default. No assertion changed.
- Live campaign finding: the Claude Code guard hook did not confine `Write`, `Edit`, `MultiEdit` and `NotebookEdit` (only the sandbox did). The hook now resolves the path the way the write would follow it (`~` is the home directory, a relative path is taken from the tool's cwd, `..` is resolved, and the deepest existing ancestor goes through realpath, so a symlinked directory or file is followed) and refuses a path outside the project workspace, under any `.git/` directory, or under the workspace folder (`.kelvyron/` or `.bootstrap/`). A dangling symlink on the way, an unresolvable path or a call without a path is refused. Each refusal with a path is audited as `guard.denied` (action `fs.write.outside`); inside a mission sandbox the audit goes through the approval broker, whose answer does not change the refusal.
- Mutation check on 36 mutants (one per Cycle 2.14 protection, each in a separate copy, deleted afterwards): 36 killed. The here-string mutant first survived, because the stdin-shell rule already makes `bash <<< "git push"` unresolved; the test now checks the precise reading.
- Tests: `tests/security/remediation-c214.test.mjs` adds 9 tests (two run the real guard hook in a fresh governed workspace, executing nothing); `frontend/tests/a413-visible.test.ts` adds 4 vitest tests. No existing test was changed.

## Cycle 2.14 mission reliability (live campaign findings R-1, R-2, S-2, S-3)

- R-2 (scope false positive): task scope matching is one function, `runtime/core/validation/scope.mjs`, used by managed missions and AGENT_FIRST submissions. Entries are normalized (`src`, `src/`, `./src/` are the same directory), a directory the agent created inside or on the way to its scope is in scope as a directory only (the manifest diff now reports `dirs`), and prefix tricks stay out: `src2/`, any `..` segment, absolute paths, and, with the workspace root, any path that resolves through a symbolic link outside the resolved scope directory (or a scope directory replaced by a link) are out of scope.
- R-1 (verification blocked in `acceptEdits`): inside the KELVYRON sandbox only, and never for read-only missions, Claude Code missions receive `--allowedTools` with a small set of test runners (default `Bash(node --test:*)`, `Bash(node:*)`, `Bash(npm test:*)`, `Bash(npm run test:*)`, `Bash(npx vitest:*)`, `Bash(npx jest:*)`, `Bash(pnpm test:*)`, `Bash(yarn test:*)`). Configure with `providers.agents["claude-code"].verificationTools` (`[]` disables it); entries outside a fixed test-runner pattern (for example `Bash(*)`, `Bash(curl:*)`, `Write`) are ignored. Trade-off: `Bash(node:*)` lets the agent run arbitrary JavaScript without a Claude Code prompt. That code runs with the agent's own rights inside the sandbox (private home and `/tmp`, read-only `.git` and `.kelvyron`, egress proxy only), and the PreToolUse guard hook still classifies every Bash command first, so the enforcement layers are unchanged; only Claude Code's own confirmation is skipped for these commands. Interpreters were already a known limit of the guard hook (Cycle 2.13).
- R-1 (deterministic validation): a task may declare `testCommand`. KELVYRON runs it itself in the validation sandbox, on a disposable copy of the workspace, before the agent-reported criteria are evaluated (gate `task:test-command`, INDEPENDENTLY_VERIFIED). A failing command fails the task whatever the agent reported. A criterion the agent reported unmet while that command passed is UNKNOWN (human review), never PASS. Without the sandbox the command does not run and nothing passes (fail closed).
- S-3 (budget): `maxBudgetUsd` is passed to the provider (`claude --max-budget-usd`) and is a provider-enforced SOFT cap: the CLI checks it after a model turn, so the reported cost can exceed it by about one turn (campaign: 0.031 USD spent on a 0.01 cap). KELVYRON now marks a mission whose reported cost exceeds the cap, or that the provider stopped for its budget, as `BUDGET_EXCEEDED` (error class BUDGET, not retryable, audited as `mission.budget_exceeded`); its result is never accepted, `missions.continue` is refused after it and once a session chain's cumulative reported cost reaches the cap, and `runWorkflow` starts no further step. Project and campaign budgets must keep a margin of at least one turn per mission. Reported cost on a subscription is an estimate.
- S-2 (`CLAUDE_CODE_MESSAGING_TOKEN` seen in the sandbox): statically confirmed that KELVYRON does not pass it. The agent environment is built only from `BASE_ENV`, the provider profile, `security.agentEnvPassthrough` and KELVYRON markers, and the name is on `NEVER_PASS`; the variable is most likely set by the Claude Code CLI itself for its own child processes inside the sandbox (value never inspected). One gap was closed: a wildcard passthrough entry (`CLAUDE_*`, `TEST_AGENT_*`, `*`) could match other host secret-like or Claude Code session variables. Wildcards now never match names containing TOKEN, SECRET, PASSW, CREDENTIAL, COOKIE, SESSION or KEY, nor `CLAUDE_CODE_*`/`CLAUDECODE*`; such names pass only by exact name, and host Claude Code credentials (`CLAUDE_CODE_*TOKEN*` and similar) only when the provider profile declares them (`CLAUDE_CODE_OAUTH_TOKEN`).
- Tests: `tests/security/remediation-c214-mission.test.mjs` adds 14 tests (mocked provider, no live run). No existing test was changed.

## Codex nested sandbox and ChatGPT login (2026-12-13)

Nested sandbox. The dedicated AppArmor profile (see "Codex nested sandbox (dedicated AppArmor profile)" in [Security](security.md)) was installed by the machine owner on the reference host. `--self-test` printed PASS; with `security.sandbox.bwrapPath` set to `/usr/local/lib/bootstrap/bwrap`, the nesting probe passed (`mission.sandbox.nested`: "a bubblewrap sandbox starts inside the KELVYRON sandbox") and a live Codex mission ran its commands inside Codex's own `workspace-write` sandbox nested in KELVYRON's.

Live failure (2026-12-13, codex-cli 0.177.3, ChatGPT login, nested sandbox already working): the mission failed in about 5 seconds with `providerExitCode` 1, `errorClass` AUTH, 0 events. The mission `stderr.log` said `Error: Not logged in. Run \`codex login\` or set CODEX_API_KEY.` Root cause: the N-07 minimal copy DELETED `tokens.refresh_token`, and Codex 0.177.3 refuses an `auth.json` without that field (offline check with a private `CODEX_HOME`, no network: deleting the field gives `failed to deserialize CLI auth from file: invalid credential JSON`; keeping it as an empty string gives `Logged in using ChatGPT`). The egress allowlist was not the cause.

Fix (`runtime/security/provider-home.mjs`, `runtime/adapters/agent-providers/codex.mjs`): the `json-minimal-copy` credential kind gained `blank` (keep the field, empty string value) next to `drop`; the Codex profile blanks `tokens.refresh_token`. A fail-closed check was added: if a removed or blanked value still appears anywhere in the copy, the mission is refused (`UNAUTHORIZED`). The live run left the content and mtime of `~/.codex/auth.json` unchanged.

Live result after the fix (one run, `BOOTSTRAP_LIVE_CODEX=1`, `security.sandbox.bwrapPath=/usr/local/lib/bootstrap/bwrap`): mission COLLECTED, task REVIEW, validation PASS, 14 JSONL events, 4 command tool calls run inside the nested Codex sandbox, result block PRESENT, observed changes equal claimed changes (`src/greet.js`), usage reported (no cost: Codex does not report it); continuation with `codex exec resume` on the same thread: COLLECTED, same session id, `farewell` added.

## Cycle 2.15: web authentication and decisions

Cycle 2.15 added the web layer of `kelvyron serve`: passkey sign-in, approval decisions confirmed with a passkey, missions started, followed up and cancelled from the browser, provider keys and settings, and the usage report. Before it, the local HTTP API (merged in Cycle 2.8) was read-only. In this first version, web sessions lived in the memory of the server process only, and the usage ledger started recording the mission id, cache tokens and the cost a provider reported (rows written before this cycle carry none of them). The residual risks left by this cycle are what Cycle 2.16 addressed.

## Cycle 2.15 workspace writer lock (residual: two KELVYRON homes on one workspace)

Before this cycle the cross-process workspace lock lived in a per-user directory (`/tmp/bootstrap-locks-<uid>` or `KELVYRON_LOCK_DIR`), and the limits section said that two different KELVYRON homes on one workspace were not coordinated. Processes with a different lock directory, another user, or another `/tmp` (container, private mount namespace) could run two writing missions in one workspace at the same time. The writing mission now also takes a writer lock that lives with the workspace (`runtime/security/workspace-writer-lock.mjs`, used by `MissionService.acquireWorkspace` for managed and interactive missions).

- Location, decided only from the workspace content so every process picks the same file: `<ws>/.git/bootstrap-workspace.lock` when `.git` is a directory with `HEAD`; `<gitdir>/bootstrap-workspace.lock` when `.git` is a worktree `gitdir:` file whose target is a git directory outside the workspace (normally `<root>/.git/worktrees/<name>`); otherwise (no git, the empty `.git` placeholder the sandbox mounts, a git directory inside the workspace) `<ws>/.kelvyron/workspace-lock/writer.lock`, in a directory created 0700 and owned by the user. The lock is per writable workspace path: the main workspace and each worktree have their own, so worktree missions still run in parallel.
- Agents cannot touch it. `.git` is always bound read-only in the mission sandbox (for a worktree mission, the main repository's `.git`, which holds the worktree's git directory, is read-only too). `<ws>/.kelvyron/workspace-lock` is now bound read-only, and `<ws>/.kelvyron` is bound onto itself, so neither can be renamed away and recreated. Verified with real bubblewrap: writing, deleting, renaming the lock, planting a reaper-guard link, moving or deleting the lock directory or `.kelvyron`, and creating a lock when none is held are all denied, while the workspace and the rest of `.kelvyron` stay writable.
- Atomic acquisition: the record is written to a private temp file and hard-linked to the lock name (`link` fails with `EEXIST`, never replaces), so a lock is never observed empty. Record: random owner id, pid, process start time from `/proc/<pid>/stat`, host name, boot id, pid namespace, a hash of `/etc/machine-id`, a hash of the real `KELVYRON_HOME` path (never the path), mission id, creation time. The owner refreshes the file's modification time while it holds the lock (heartbeat, every `min(60 s, maxAge/4)`).
- Stale only by verifiable death: same host name and boot id and same pid namespace, and the pid is gone or now has another start time (reused pid); or same host name and machine id with another boot id (the machine rebooted). A record that cannot be verified (another host, another container or pid namespace, an unreadable record) is held until its heartbeat has stopped for longer than `resources.workspaceLockMaxAgeMs` (default 1 hour, minimum 10 seconds). A live owner on this kernel is never stolen from, however old its lock.
- Reaping uses an exclusive reaper guard next to the lock and the atomic claim-and-verify removal of A45-04: only the exact stale record observed is removed; a live reaper guard is never removed. Release is by the owner only (owner id check, then claim-and-verify).
- Refusals: a lock path, reaper guard, `.git`, `.kelvyron` or lock directory that is a symbolic link or not a regular file or directory is refused with `INTEGRITY`; a lock that cannot be created (read-only or foreign `.git`) refuses the writing mission (`PERMISSION_DENIED`). Nothing is followed or created through a link.
- Order and waiting: the per-user lock is taken first, then the workspace lock, both without blocking. When the workspace lock is held, the per-user lock is released before waiting, so no process waits while holding a lock. The wait is bounded by `resources.workspaceWaitMs`, then `CONFLICT`. Audit events: `mission.workspace.wait` (once per mission, with the lock that was held and the holder's mission id, pid, host and home hash), `mission.workspace.acquired` (lock file and kind), `mission.workspace.reaped` (previous holder and reason), `mission.workspace.refused`, `mission.workspace.conflict`.
- Integrity manifest: in a non-git workspace the lock is released before the second manifest, so its file `.kelvyron/workspace-lock/writer.lock` (that exact file, only when the mission's lease used it) is left out of the manifest; it is not reported as a deletion made by the agent. The directory itself stays in the manifest, and in a git workspace nothing is left out.
- Kept unchanged: the per-user lock of N-04 and the per-task lock. Correction made at the same time: item 9 of the design list in the security page used to say that the lease relied on RUNNING mission records; it has used the N-04 lock since remediation cycle 2.
- Tests: `tests/security/remediation-c215.test.mjs` adds 10 tests: location and record content, owner-only release; link and special-file refusal (lock, guard, `.git`, `.kelvyron`, lock directory, through the lease with the per-user lock released again); reaping after SIGKILL of a real owner process, reused pid, reboot, and unverifiable records only after the max age; a live lock never stolen (old file, short max age, live reaper guard) and the heartbeat; six processes, each with its own home and lock directory, never overlapping on a git and a non-git workspace; worktrees in parallel; two runtimes with different homes and lock directories running complete missions (real sandbox, fixture agent) one after the other; two separate KELVYRON processes doing the same on a non-git workspace; the bounded wait ending in `CONFLICT`; the lock file not reported as a workspace change; and the sandbox attacks above. Each multi-process test gives every participant its own `KELVYRON_HOME` and `KELVYRON_LOCK_DIR`, so only the workspace lock can serialize them. Mutation check: removing the read-only bind, the `.kelvyron` self-bind, the workspace lock from the lease, the link check, the owner check on release, the reaper guard, the liveness verdict, or the max-age rule each makes at least one of these tests fail. No existing test was changed.

## Cycle 2.16: web hardening

Cycle 2.16 closed what could be closed of the Cycle 2.15 residual risks, and stated what cannot.

- Web decisions need the separate approver identity by default: in the in-process mode, web approval decisions and provider key changes became read-only unless `security.web.allowInProcessDecisions = true`. In the opt-in, the in-process grants are made by the serve process, as they were in Cycle 2.15.
- Sealed passkey store: `$KELVYRON_HOME/web/credentials.json` gained its seal. A store created before this cycle has no seal and is reported UNSEALED until `kelvyron web credentials seal` is run once.
- Provider key custody: in daemon mode the approval daemon holds the keys; in the in-process mode keys are encrypted under a keyring wrapping key. Plaintext entries stored before this cycle are migrated at the next runtime start (audited `provider.keys.encrypted`).
- Sessions survive a restart: hashed ids only, `web/sessions.json` (0600, HMAC), idle and absolute expiry kept; sign-out, `web sessions revoke`, passkey revocation and TOTP disable stay final across a restart; the id still rotates at each sign-in, and the sign-in limiter and its lockout persist too.
- Browser end to end: `tests/e2e/web-e2e.mjs` was added. It found two bugs, both fixed: signing out sent the browser to a page that could no longer load, and in daemon mode the security report flagged the approver passphrase as missing ("1 safety check failed") although the daemon holds it; it now asks the daemon and reports PASS, or FAIL when the daemon is unreachable.
- The web residual risks in [Security](security.md) are those left after this cycle.
- Tests: `tests/security/remediation-c216.test.mjs`, `tests/security/remediation-c216-daemon.test.mjs`.

## Cycle 2.17: task runs from the web UI

- `POST /tasks/{id}/run`, which started agent missions, now also started AI-executor tasks (provider calls, or a read-only agent mission) and gate tasks. The cap of 2 web-started runs, which counted missions only, now counted missions and AI runs together.
- `POST /executions/{id}/cancel`, execution records and `execution.*` events, and agent-backed analysis (`providers.ai.useAgentsForAnalysis`) were added (see "Task runs from the web UI" in [Security](security.md)).
- The integrity manifest leaves out the transient files of the writer lock; any other file in the lock directory is still reported.
- Tests: `tests/integration/web-task-runs.test.mjs`, `tests/integration/task-executions.test.mjs`, `tests/unit/c217-usage-redaction.test.mjs` (numeric token counts are kept by the redaction, every other token field is still redacted), `tests/security/remediation-c217-lock.test.mjs` (writer lock transient files left out of the integrity manifest, any other file in the lock directory still reported), `frontend/tests/c217-task-runs.test.tsx`. Browser end to end: `tests/e2e/web-task-run-e2e.mjs` (an analysis task started from the task page, approval with passkey step-up, live execution panel; `--live` with the real Claude Code).

## Fewer passkey prompts and the autonomy mandate (2026-12-14)

These features were developed as internal phases 7 and 8 of the objective delivery work (workflow `objective-delivery`, version 2.0.0, see docs/objective-delivery.md).

- Phase 7: the decision window (`security.web.decisionWindowMinutes`), batch approval of 1 to 20 pending requests (never DESTRUCTIVE ones) with one confirmation, and derived agent runs from the approval of the plan and its tasks.
- Phase 8: the autonomy mandate (`run.autonomy`) with agent deliberation for gates, request changes at the plan or at the acceptance, and the `derive` operation of the approval daemon for the mandate and for the approval of the plan and its tasks.

## Agent questions (2026-12-14)

Until this change the web missions section said that answering a question asked by a running agent was not supported: missions run non-interactively (no stdin channel), so a follow-up could only continue a finished session, and the residual risks listed "Agent questions are not supported". Agent questions were then added: an agent that needs a decision asks and stops, the task waits BLOCKED, and the answer of a person (`kelvyron task answer` or `POST /tasks/{id}/answer`) resumes the same agent session in a new mission. A running mission still cannot be messaged or interrupted.

## Residual risks by finding id

The residual risks listed in [Security](security.md) ("Limits and residual risks" and the web "Residual risks") correspond to these findings, accepted at the time and still documented:

- N-02: a socket that a host process creates inside a bound tree after the sandbox started is reachable from the sandbox (verified).
- C2-04: the audit anchor can be rewritten by an unconfined same-user process; no external anchor.
- A42-05: a legacy repository can ship unsigned audit history (`unauthenticatedLegacyEntries`). A42-06: deleting the entry written during a crash window is recorded as `drop-pending`. A42-08 and A42-09 were accepted without change; their text is not part of the published documentation.
- A45-04: the atomic claim used to reap a stale lock narrows the race but is not a full mutual-exclusion guarantee.
- A45-06: the trust record follows symbolic links, duplicate keys take the last value (the duplicate-key part is mitigated by the `config trust` view, A412-05), and the record is not bound to the project id.
- A47-04, A48-05, A410-07, A410-08: the confined-write windows that remain without `openat` (`ensureDir` before the pin, a directory moved out after the post-check).
- A48-08: synchronous API handlers. A48-09: the API may create keys on a fresh home, exposes the workspace path, unauthenticated `/health`. A48-10 and A410-02: agent-session refusals and author labels rely on environment markers. A48-12: `O_NOFOLLOW` covers the last component only in the exchange directory.
- A49-06: the Origin check on reads compares host names only. A49-07: the session-state copy walks path strings below the confined root. A49-09: cursors live as long as the server process. A410-12: a small eviction window under a slow-header flood.
- Before the workspace writer lock (Cycle 2.15), the limits section said that two KELVYRON homes on one workspace were not coordinated; KELVYRON processes of a version from before that lock still take only the per-user lock. The known limitations accepted at the close of audit 4.13 (A413-01 to A413-07) were fixed in Cycle 2.14.

## Implementation history

Passages moved out of docs/implementation-status.md on 2026-12-14, when that document was reduced to the current status. Internal version numbers ("2.1", "2.1.0", "v2.1") are the versions of the records they belong to (audits, cycles), not the product version; the product version restarts at 0.1.0 for the first public release (CHANGELOG.md). Version 0.1.0 was internally 2.1.0.

### Before the first release

- Codex integration: run live with codex-cli 0.153.4 (mission, events, continuation, and as reviewer in the cross-provider workflow). That cross-provider live run predates the 2.1 sandbox and has not been repeated since.
- Remediation cycle 2: Claude Code agent missions re-run LIVE inside the 2.1 sandbox (network namespace, egress proxy, private home, access token only, with /home, /opt, /var, /snap masked): mission, live events, session continuation, guard hook.
- 2.1.0 audit: full suite 522 of 522 with forced file storage and forced SQLite.

### Finding identifiers used in the capability tables

The capability rows were labeled with the ids of the audit findings they remediate:

- V-01 workspace-derived execution sandboxed; V-02 network namespace, socket masking, egress proxy; V-03 private provider home; V-04 sensitive workspace configuration forces REVIEW; V-05 home credentials unreachable; V-06 environment allowlist; V-07 relocation without links or special files; V-08 approval field validation; V-09 broker uses task-bound approvals only; V-11 self-test covers the real boundary.
- H1 read-only reviews enforced by the operating system; H5 concurrent missions serialized or isolated in worktrees.
- M2 agent-reported versus verified criteria; M3 closed tasks cannot be continued; M4 interrupted missions recovered.
- N-01 workspace config cannot choose destinations or credential variables; N-02 structural socket masking; N-03 integrity manifest with ctime; N-04 inter-process workspace and task locks; N-05 approver passphrase, no self-grant through a fake terminal; N-06 interactive sessions with full supervision; N-07 Codex credential without refresh token; N-08 audit head mandatory; N-09 allow-list address validation; N-10 safe worktree path; N-11 one environment passthrough policy.
- C2-01 / C41-01 untrusted project config cannot pick host commands; C41-02 init never trusts a pre-existing config; C2-02 / C41-04 / C41-06 research address policy; C2-03 / C41-03 audit anchor outside the audit directory (limit: C2-04, an unconfined same-user process); C41-05 crash-consistent audit append. These rows were marked "implementer tests; independent re-audit pending" (tests: remediation-c22, audit-c2-fixes).

### Cycle 2.13 and audit 4.13

- Claude Code live tests re-run during audit 4.13, after remediation cycle 2.13 (user authorized, budget cap 1 USD per mission, no remote): 3/3 pass, including the guard hook blocking `git push origin main` and the disguised `git -C . push origin main` in a real session. Claude Code managed missions: supervised, live-verified.
- Final audit 4.13: ACCEPT at Level A. The A413 findings were then fixed in Cycle 2.14 (pending audit 4.14).

### Cycle 2.14

- Mission reliability: normalized scope matching (R-2), sandbox-only verification tools and Bootstrap-run task `testCommand` (R-1), BUDGET_EXCEEDED on provider soft-cap overrun with continuation and workflow stop (S-3), wildcard env passthrough closed for secret-like and CLAUDE_CODE_* names (S-2). Implementer tests with a mocked provider; not live re-verified (tests/security/remediation-c214-mission.test.mjs, docs/security.md "Cycle 2.14 mission reliability").

### Cycle 2.15

- HTTP API write side: web sign-in, approval decisions, missions, SSE.
- Usage report `GET /usage`; ledger rows gained mission id, cache tokens and provider-reported cost.
- Provider keys and settings from the web UI.
- Web UI sign-in, decision dialog, mission console, usage page, provider configuration.
- Workspace writer lock: writing missions serialized across KELVYRON processes whatever their KELVYRON_HOME (then in `.git`, the worktree git dir, or `.bootstrap/workspace-lock`; now `.kelvyron/workspace-lock` for non-git workspaces). Status at the time: PASS (implementer tests, mocked fixture agent, real bubblewrap; not independently audited; no network filesystem tested).

### Cycle 2.16

- Web decisions need the approver daemon by default; sealed in-process passkey store.
- Provider key custody: daemon-held keys, in-process AES-256-GCM under a keyring wrapping key.
- Persisted web sessions and sign-in limiter.
- Browser end to end (`tests/e2e/web-e2e.mjs`, outside npm test): 14/14 steps after the cycle.

### Cycle 2.17

- Visible AI task runs (execution records, attempts, SSE `execution.*`, cancel), agent-backed analysis and planning (`providers.ai.useAgentsForAnalysis`), start control with the precise reason (`startability`, 409 `NOT_STARTABLE`).
- Frontend: 349 vitest tests.

### 2026-12-12 and 2026-12-13

- 2026-12-12: Codex mission without the dedicated AppArmor profile verified live to fail closed with an explicit reason.
- 2026-12-13: Codex live (user authorized, codex-cli 0.177.3, ChatGPT login, dedicated AppArmor profile installed): 1/1 pass after fixing the credential copy (mission, live events, session continuation, nested Codex sandbox).
- 2026-12-13: web task run checked end to end in a real browser (`tests/e2e/web-task-run-e2e.mjs --live`, user authorized): an analysis task started from the task page ran as a read-only Claude Code mission (not on the local Ollama), approval with passkey step-up, live execution panel, deliverable produced, no project file changed, 0.05 USD reported; 7/7 steps.

### 2026-12-14

- Before the xAI provider: 607 tests; the full run gave 605 pass and 2 fail, both expectations that the web server does not offer agent questions, which it now does by design; updated, their files re-run: 53 of 53 pass (Node 24, Linux, bubblewrap 0.9.0).
- xAI provider added: full suite 614 of 614; tests/unit/xai-provider.test.mjs then 7/7.
- `web-e2e.mjs` 17/17 with two projects (switcher opened in the browser, reads follow the project chosen, usage of every project) and an expired session (the page gives way to sign-in, then comes back). Frontend: 449 vitest tests pass.
- License changed from MIT to AGPL-3.0-or-later (SPDX headers, contribution files, source link in the web UI); full suite after the change: 614 of 614. Two editions (docs/editions.md): contributions under a CLA (CLA.md, CLA Assistant workflow), the web UI shows the edition from the package license.
- Later the same day (after the rename from Bootstrap Orchestrator to KELVYRON): full suite 641 of 641, frontend 449 of 449, web e2e 17/17, CLI 94 commands.

## Web UI design history

Moved from docs/frontend.md during the 0.1.0 documentation pass (2026-12-14). The current layout and behavior of the web UI stay described in docs/frontend.md; this section keeps how they came to be.

### Control center: the "airy" version (v1)

The first Control center was a scrolling reading column with closed disclosures ("airy"). Operators found it quiet but indirect: the map was one block among many and details hid behind clicks. It was replaced by a supervision room: the current facet's visual takes the whole screen as a pan and zoom canvas, state is read on the canvas itself, and everything else floats over it or slides in on demand.

### Control center v2: first palette of the room

The first room used navy night `#070b14` with a 32px plotting grid, panels `#0b111e` at 92% with blur, one accent (signal blue `#6aa8ff`, also "running"), and four semantic states: done `#43c98d`, needs a person `#e8b54a`, blocked `#f39a52`, failed `#ff7a7a`; not started slate `#6b7b96`. Measured contrast on the background: text 16.3:1, muted 9.1:1, faint 6.4:1, accent 8.1:1, state colors 7.8 to 10.4:1, slate (lines only) 4.6:1; all at least 5.6:1 for text on every panel surface. v3 kept the accent and the state colors and moved to the tonal layers now in `src/styles/index.css`.

### Control center v3: critique of v2

Screenshots taken headless at 1440x900 and 1920x1080, every facet:

- The all-work dependency graph was one giant column of about 140 unlinked archive tasks, with long vertical edges cutting across it. The minimap was a useless sliver, and the facet card sat on top of nodes.
- On the process map a decision gate looked like any other stage. There was no progress inside stages, parallel stages were signalled only by a tiny icon, and secondary text was about 9px.
- Opening the inspector hid the selected node, and the selection chips ran under the sheet.
- The HUD was about ten unrelated boxes plus a permanent large legend. The execution view dimmed everything to 55%, which looked murky. At 1440px the top bar wrapped and overlapped.

v3 answered with one glass HUD, the camera rule (the selection is centred in the free area), a layered dependency graph with folded clusters and highlights, step columns and gate diamonds on the process map, compact nodes, a far level of detail and a skeleton while loading. These are described as current behavior in docs/frontend.md, "Control center".

### Control center v3: component changes

How each component changed in the move from v2 to v3:

| Component | File | Change |
| --- | --- | --- |
| `ControlCenterPage`, `useControlKeys`, `escapeSelection` | `src/pages/ControlCenterPage.tsx` | rewritten |
| `Viewport`, `useReveal` | `room/Viewport.tsx` | new |
| `ProcessScene`, `layoutProcess`, `processMini`, `SceneDefs` | `ProcessCanvas.tsx` | refactored from `ProcessCanvas` (HTML boxes) |
| `GraphScene`, `layoutTaskGraph`, `graphMini` | `room/GraphScene.tsx` | new, from `TaskGraphView`'s drawing and keys |
| `RoomContext`, `SlideOver`, `CanvasNotice`, `Hud`, `ProcessText`, `GraphText`, `TextSurface`, `useReducedMotion` | `room/RoomUi.tsx` | new |
| `KpiChips` | `room/Kpis.tsx` | new |
| `Legend` | `room/Legend.tsx` | new |
| `tone.ts` | `room/tone.ts` | new |
| `FacetTrack` | `FacetTrack.tsx` | restyled |
| `RunPicker`, `ControlSearch`, `SelectionThread`, `FacetJumps` | | reused |
| `LatestEvents` | `LatestEvents.tsx` | restyled |
| `HelpMenu` | `StatusLegend.tsx` | trimmed (legend moved to `Legend`) |
| `Inspector` | `Inspector.tsx` | reworked |
| `ProcessFacet`, `RunCanvas`, `useRunScene`, `FacetCard` | `facets/ProcessFacet.tsx` | rewritten |
| `DependenciesFacet`, `GraphCanvas`, `scopeGraph` | `facets/DependenciesFacet.tsx` | rewritten |
| `ExecutionFacet`, `ExecutionDetail`, `useAllTasksGraph` | `facets/ExecutionFacet.tsx` | rewritten |
| `DeliverablesFacet`, `DeliverableDetail` | `facets/DeliverablesFacet.tsx` | rewritten |
| `flow.ts`, `trace.ts`, `LogView`, `TaskInsight`, `useAdapterQuery`, `QueryView`, `GapNotice` | | reused unchanged |
| `AgentMatrix`, `DefinitionPanel`, `ValidationList`, `RunEvents`, `RunTasks`, `runEvents` | `src/components/workflows/RunPanels.tsx` | extended |

Removed: `TaskGraphView` (its drawing and keyboard model moved to `GraphScene`, its text version to `GraphText`), and from `ui.tsx` the `Panel`, `Disclosure`, `Headline` and `CHIP_BTN` helpers of the airy version.

### Control center: audit fixes

- Layout robustness (audit A411-05): every step of the layered layout became iterative, duplicate edges are dropped, and very large graphs degrade to a simplified layout instead of overflowing the stack.
- URL values looked up only through `Map` or own-property checks (audit A411-04), and every id placed in a link path or query passed through `encodeURIComponent` (audit A411-09).

### Control center endpoints: open items when they were added

When the Control center read models were added to the runtime (`GET /workflows/{workflowId}/definition`, `GET /missions`, mission logs, deliverables and their content), the following were left optional: a `status` or `agent` filter on `GET /missions`, `missionId` and `stageKey` on the deliverables of `GET /tasks/{id}`, and a deliverable summary and size per version (both null).

### Labels of the web UI features

The web UI features were introduced in development cycles: sign-in with passkeys, approval decisions, missions, provider keys and usage (cycle 2.15); the sealed passkey store, sessions kept across restarts and the in-process opt-in (cycle 2.16); task runs of the AI executor and agent analysis on a subscription (cycle 2.17); the visible governance pages (phase 5); fewer passkey prompts with the decision window and batch approval (phase 7); objectives from the web with the agents' mandate (phase 8). Before workspaces, an address had no project prefix. The objective-delivery workflow definition 1.0.0, used only during development, had five phases (Understand, Plan, Tasks, Work, Acceptance); 2.0.0 merged Plan and Tasks into one decision.

## Workflow history

### Objective delivery: runs started with version 1.0.0 (from docs/objective-delivery.md)

Runs started before 2.0.0 keep their three decisions (plan approval, task list approval, acceptance) and run to the end as they were planned; their views keep the steps that the current definition no longer has.

`kelvyron plan "objective" --workflow generic-plan` keeps the previous behavior: plan and plan approval only, nothing is created or executed.
