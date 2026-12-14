# Publishing the repository

What is ready in the repository, and the steps that only the owner can take when the project goes public.

## Ready

- License: GNU AGPL, version 3 or later. Full text in `LICENSE` (and `LICENSES/AGPL-3.0-or-later.txt`), `"license": "AGPL-3.0-or-later"` in both `package.json` files, an SPDX header in every source file (`frontend/public/` excepted: brand assets).
- Network use (AGPL section 13): the web UI shows the license on every page, the sign-in page included, and a "Source code" link as soon as `repository` is set in the root `package.json` (`frontend/src/app/source.ts`, read at build time by `frontend/vite.config.ts`, https only).
- Contribution: `CONTRIBUTING.md` (setup, tests, rules, Contributor License Agreement), `CLA.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md` (private reporting), `AUTHORS.md`, `TRADEMARKS.md` (name and logos reserved), `THIRD_PARTY_NOTICES.md` with the license texts in `LICENSES/third-party/`.
- GitHub: issue and pull request templates, and `.github/workflows/ci.yml` (runtime tests with bubblewrap, web UI checks) and `.github/workflows/cla.yml` (CLA Assistant Lite: a pull request waits until its authors have signed; signatures on the `cla-signatures` branch). Neither workflow has run yet: check their first runs.
- Two editions: this repository is the Community Edition; the commercial edition lives in a private repository that follows it ([editions.md](editions.md)).
- Audit before publication (2026-12-14): no real key, token or private key in the files or in the git history (only synthetic test values such as `sk-ant-api03-FAKE...`), no personal path or address in the files. All third-party components are under licenses compatible with the AGPL (MIT, ISC, SIL OFL 1.1).

## Steps for the owner

1. Author address in the history. Every commit records the author's name and e-mail address, and they become public with the repository. To publish under a GitHub no-reply address instead, either publish a fresh history (a new repository whose first commit is the current tree) or rewrite the author of the existing commits before the first push. Both are decisions for the owner; nothing here rewrites history. For new commits: `git config user.email <id>+<login>@users.noreply.github.com`.
2. Repositories: the Community Edition is `https://github.com/zepekegno224/kelvyron` (public), the commercial edition `https://github.com/zepekegno224/kelvyron-pro` (private). `repository` in the root `package.json` points to the public one, so the web UI shows its "Source code" link; after a rebuild, check that it appears in the sidebar.
3. On GitHub: enable private vulnerability reporting (Settings, Code security), protect `main` (pull requests, the CI and CLA checks required), add your own login to `allowlist` in `.github/workflows/cla.yml`, and add a short description and topics.
4. Have `CLA.md` reviewed by a lawyer before the first outside contribution, and create the private repository of the commercial edition ([editions.md](editions.md)).
5. Push the release branch, open the pull request to `main`, check the first CI run.
6. Optional: register the KELVYRON name as a trademark if it should be protected beyond `TRADEMARKS.md`; `frontend/public/README.txt` notes that the visual identity has had no trademark clearance.
