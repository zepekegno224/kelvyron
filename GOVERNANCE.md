# Governance contract

Operating contract for anyone (human or agent) working in a KELVYRON-governed workspace.

1. Canonical state (tasks, approvals, audit, missions) lives in the project's protected directory, `<KELVYRON_HOME>/projects/<projectId>/`, outside the workspace, and is changed only through the `kelvyron` CLI or the runtime API. `ACTIVE.md` and reports in `.kelvyron/` are generated views.
2. Every operation is classified. READ_ONLY and LOCAL_WRITE proceed. SENSITIVE, DESTRUCTIVE and EXTERNAL need an approval naming the exact action, target and environment. Unknown operations are SENSITIVE.
3. Approvals, reviews and knowledge verification are decided by a human, in an interactive terminal (approver passphrase) or in the web UI (passkey). Under a mandate the human granted for one objective (`kelvyron plan --agents-decide`, see `docs/objective-delivery.md`), agents may decide some of its gates, each decision derived from that mandate. Agents request; they never grant on their own.
4. A task is COMPLETED only after validation PASS (acceptance criteria with evidence, no secrets, quality gates, scope) or a documented human exception. A check that did not run is never PASS.
5. Findings carry evidence levels. Sourced findings cite recorded sources. Nothing is fabricated: no market sizes, prices, customer numbers or statistics without a source.
6. Existing user files and configuration are never overwritten. Integration uses marked blocks, additive JSON merges, backups and a rollback manifest.
7. Commit messages describe the change only. They never mention an agent, model, AI provider or tool, and use no em dash or double hyphen.
8. Nothing is committed, pushed, merged, rebased, deleted, migrated, deployed, purchased or sent externally without an approval.

Existing projects keep their `.bootstrap/` workspace folder, the name used before the rename. See `docs/governance.md` and `docs/security.md` for details and limits.
