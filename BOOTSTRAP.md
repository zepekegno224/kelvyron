# BOOTSTRAP.md

Operating contract for anyone (human or agent) working in a Bootstrap-governed workspace.

1. Canonical state lives in `.bootstrap/state` and is changed only through the `bootstrap` CLI or the runtime API. `ACTIVE.md` and reports are generated views.
2. Every operation is classified. READ_ONLY and LOCAL_WRITE proceed. SENSITIVE, DESTRUCTIVE and EXTERNAL need a human approval naming the exact action, target and environment. Unknown operations are SENSITIVE.
3. Only a human on the interactive terminal channel decides approvals, reviews and knowledge verification. Agents request; they never grant.
4. A task is COMPLETED only after validation PASS (acceptance criteria with evidence, no secrets, quality gates, scope) or a documented human exception. A check that did not run is never PASS.
5. Findings carry evidence levels. Sourced findings cite recorded sources. Nothing is fabricated: no market sizes, prices, customer numbers or statistics without a source.
6. Existing user files and configuration are never overwritten. Integration uses marked blocks, additive JSON merges, backups and a rollback manifest.
7. Commit messages describe the change only. They never mention an agent, model, AI provider or tool, and use no em dash or double hyphen.
8. Nothing is committed, pushed, merged, rebased, deleted, migrated, deployed, purchased or sent externally without an approval.

See `docs/governance.md` and `docs/security.md` for details and limits.
