# Contributing to KELVYRON

Thank you for your interest. KELVYRON governs AI models and coding agents: most of its value is in its safety properties, so contributions are reviewed with security first.

## Before you start

- Bugs and ideas: open an issue with the matching template. For a large change, open an issue first so the design can be agreed before you write it.
- Vulnerabilities: never in a public issue. Follow [SECURITY.md](SECURITY.md).
- Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) applies everywhere in the project.

## Contributor License Agreement

KELVYRON exists in two editions (see [docs/editions.md](docs/editions.md)): the Community Edition, this repository, free software under the GNU AGPL, version 3 or later ([LICENSE](LICENSE)); and a commercial edition offered by the maintainer under other terms. So that contributions can go into both, every contributor signs the [Contributor License Agreement](CLA.md) once, before the first pull request is merged.

- You keep the copyright on your work. You grant the maintainer a license to use it in every edition, including the commercial one.
- In return, every contribution accepted into the Community Edition stays available under the AGPL (section 4 of the agreement).
- Signing is a comment in your pull request: the CLA check posts the exact sentence to copy, and records your signature (GitHub account, date, pull request) once, for all your future contributions. Its result is the "CLA" status of the pull request; post `recheck` to run it again. The email of your commits must be linked to your GitHub account, so that the check knows who wrote them.

If you contribute as part of your job, check that your employer agrees, or ask for the corporate agreement in an issue.

## Development setup

- Linux (agent missions run in a bubblewrap sandbox; on Windows use WSL2). Node.js 24 is used in development; the runtime supports Node.js 20 or newer, and SQLite storage needs Node.js 22.5 or newer.
- The runtime has no npm dependencies. The web UI is in `frontend/` (React, TypeScript, Vite): `cd frontend && npm ci`.
- bubblewrap (`bwrap`) for the sandbox and security tests. On distributions that restrict unprivileged user namespaces with AppArmor (Ubuntu 24.04 and later), see `docs/security.md`, "Codex nested sandbox".

## Running the tests

Always run the tests with a throwaway home so they never touch your real configuration:

```bash
KELVYRON_HOME=$(mktemp -d) node --test --test-concurrency=1 "tests/**/*.test.mjs"
cd frontend && npx tsc --noEmit -p . && npx vitest run && npx vite build
```

In continuous integration (`.github/workflows/ci.yml`) the runtime suite runs in 3 parts on 3 machines (`--test-shard=1/3` to `3/3`, also usable locally), and is skipped for a pull request that changes only `frontend/`, `docs/` or a Markdown file at the root; the web UI checks always run.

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
4. Fill in the pull request template, including what you verified and what you could not verify, and sign the CLA when the check asks for it.

A maintainer reviews every pull request. Changes to the sandbox, the approval engine, secret handling, the web authentication or the Git Guard get a second, security-focused review.

## License of your contribution

Your contribution is published in the Community Edition under the GNU Affero General Public License, version 3 or (at the maintainer's option) any later version, and may also be used in the commercial edition, as set out in the [Contributor License Agreement](CLA.md). You keep the copyright on your work; add yourself to [AUTHORS.md](AUTHORS.md) in your pull request if you wish.
