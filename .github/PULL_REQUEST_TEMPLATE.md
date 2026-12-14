## What this changes

<!-- What the change does for the person using KELVYRON, and why. Link the issue: Fixes #123 -->

## Security impact

<!-- Does it touch the sandbox, approvals, secrets, web authentication, the Git Guard, network access or spending? If so, explain how the protection still holds. Write "none" otherwise. -->

## Verification

<!-- Paste the summary lines. Say what you could not verify. -->

- [ ] Runtime tests: `BOOTSTRAP_HOME=$(mktemp -d) node --test --test-concurrency=1 "tests/**/*.test.mjs"`
- [ ] Web UI: `npx tsc --noEmit -p . && npx vitest run && npx vite build` (in `frontend/`), if the UI changed
- [ ] Documentation updated (`docs/`, `docs/cli-reference.md` regenerated after a CLI change)
- [ ] No security test removed or weakened; only synthetic credentials and data
- [ ] I have signed the Contributor License Agreement (CLA.md), or will when the CLA check asks
