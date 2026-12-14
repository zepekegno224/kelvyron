# Contributing to KELVYRON

Thank you for your interest. KELVYRON (Bootstrap Orchestrator) governs AI models and coding agents: most of its value is in its safety properties, so contributions are reviewed with security first.

## Before you start

- Bugs and ideas: open an issue with the matching template. For a large change, open an issue first so the design can be agreed before you write it.
- Vulnerabilities: never in a public issue. Follow [SECURITY.md](SECURITY.md).
- Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies everywhere in the project.

## Developer Certificate of Origin (sign-off)

The project is licensed under the GNU AGPL, version 3 or later ([LICENSE](LICENSE)). Contributions are accepted under the same license; there is no separate contributor agreement. Instead, every commit must be signed off: by adding a `Signed-off-by` line you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/), that is, that you wrote the change or otherwise have the right to submit it under the project's license.

```bash
git commit -s -m "What the change does"
# adds: Signed-off-by: Your Name <you@example.org>
```

Use your real name (or the name you are publicly known by) and an address you control; a GitHub no-reply address is fine. Pull requests with unsigned commits cannot be merged (`git rebase --signoff main` fixes a branch).

## Development setup

- Linux (agent missions run in a bubblewrap sandbox; on Windows use WSL2). Node.js 24 is used in development; the runtime supports Node.js 20 or newer.
- The runtime has no npm dependencies. The web UI is in `frontend/` (React, TypeScript, Vite): `cd frontend && npm ci`.
- bubblewrap (`bwrap`) for the sandbox and security tests. On distributions that restrict unprivileged user namespaces with AppArmor (Ubuntu 24.04 and later), see `docs/security.md`, "Codex nested sandbox".

## Running the tests

Always run the tests with a throwaway home so they never touch your real configuration:

```bash
BOOTSTRAP_HOME=$(mktemp -d) node --test --test-concurrency=1 "tests/**/*.test.mjs"
cd frontend && npx tsc --noEmit -p . && npx vitest run && npx vite build
```

The automated suite needs no network and no account: AI calls use a labeled scripted test double, agent missions use a fake agent CLI (`tests/fixtures`). Live tests (`tests/live`) call real providers and may cost money; they run only when you opt in (see `README.md`).

## Rules for changes

- Security tests are never removed or weakened to make a suite pass, and an expected result is never changed to hide a failure. If a behavior changes on purpose, say so in the pull request and explain why the new expectation is right.
- Use synthetic credentials and disposable fixtures only. Never commit a real key, token, password, personal path or personal data; `.env` and key files are ignored by git.
- Unknown operations are treated as sensitive. A new action that can change files, spend money, reach the network or touch git goes through the Execution Guard with the right security class, and is documented in `docs/security.md`.
- Never log credentials, tokens or secret values; pass anything user- or agent-provided through the existing redaction and terminal-text filters.
- Keep the runtime free of npm dependencies. A new frontend dependency must be under a license compatible with the AGPL (MIT, ISC, BSD, Apache-2.0, OFL for fonts) and be listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- New source files start with the license header:

  ```js
  // SPDX-License-Identifier: AGPL-3.0-or-later
  // SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
  ```

- Update the documentation that describes the behavior you change (`docs/`), and regenerate the CLI reference after a CLI change: `node scripts/gen-cli-reference.mjs`.
- Commit messages say what the change does for the person using it. Commit messages must not credit AI tools (the Git Guard refuses such attributions); you remain the author and responsible for what you submit, whatever tools you used.

## Pull requests

1. Fork, create a branch from `main`, keep the change focused.
2. Add or update tests that fail without your change.
3. Run the backend suite and the frontend checks above; paste the summary lines in the pull request.
4. Fill in the pull request template, including what you verified and what you could not verify.

A maintainer reviews every pull request. Changes to the sandbox, the approval engine, secret handling, the web authentication or the Git Guard get a second, security-focused review.

## License of your contribution

By contributing you agree that your contribution is licensed under the GNU Affero General Public License, version 3 or (at your option) any later version, as stated by your sign-off. You keep the copyright on your work; add yourself to [AUTHORS.md](AUTHORS.md) in your pull request if you wish.
