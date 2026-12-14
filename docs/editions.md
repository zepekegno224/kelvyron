# Editions

KELVYRON comes in two editions built from the same core.

| | Community Edition | Commercial Edition |
|---|---|---|
| Repository | `kelvyron`, public (this repository) | `kelvyron-pro`, private |
| Content | the core | the core, plus features of the commercial edition |
| License | GNU AGPL, version 3 or later | the maintainer's commercial license |
| Contributions | open, under the [Contributor License Agreement](../CLA.md) | the maintainer only |
| Web UI notice | "Community Edition · Free software, AGPL-3.0-or-later · Source code" | "Commercial Edition" |

The web UI tells which edition it is from `license` in the root `package.json` (`frontend/src/app/source.ts`): an AGPL license is the Community Edition and shows the source link (`repository`); any other license is the commercial edition.

## Why it is allowed

The maintainer owns the copyright on the core, and every contributor grants the maintainer, through the CLA, the right to use their contributions under other licenses too. So the same code can be published under the AGPL and licensed commercially. In return the CLA commits the maintainer to keep every accepted contribution available under the AGPL.

What can never go into the commercial edition: code someone contributed without signing the CLA, and third-party code under the GPL or AGPL. Third-party code under permissive licenses (MIT, ISC, BSD, Apache-2.0) is fine in both, with its notice.

## Setting up the two repositories

1. Publish the Community Edition: a public repository `kelvyron` on GitHub, with this repository's `main`.
2. Create an empty **private** repository `kelvyron-pro` on GitHub. Do not use the "Fork" button: a fork of a public repository is public.
3. Make it a copy that follows the Community Edition:

   ```bash
   git clone https://github.com/<account>/kelvyron.git kelvyron-pro
   cd kelvyron-pro
   git remote rename origin upstream
   git remote set-url --push upstream DISABLED   # the private edition can never be pushed to the public repository
   git remote add origin https://github.com/<account>/kelvyron-pro.git
   git push -u origin main
   ```

4. In `kelvyron-pro`, mark the edition:
   - root `package.json`: `"license": "SEE LICENSE IN LICENSE"`, and no `repository` pointing to the public repository;
   - `LICENSE`: the commercial license. It should state that files also published in the Community Edition (those with an AGPL header) are available under the AGPL from the public repository, and that holders of a commercial license receive them under the commercial license;
   - new files of the commercial edition carry `// SPDX-License-Identifier: LicenseRef-KELVYRON-Commercial`;
   - remove `.github/workflows/cla.yml` (no outside contributions there).

The commercial license is a legal document: have it written or reviewed by a lawyer. The same applies to `CLA.md` before the first outside contribution.

## Day to day

- Work on the core happens in the Community Edition first, then reaches the commercial edition:

  ```bash
  cd kelvyron-pro
  git fetch upstream
  git merge upstream/main
  ```

- Features of the commercial edition stay in `kelvyron-pro` only. Keep them in their own directories (for example `pro/`) and plug them into the core through its extension points (such as `registerAIProvider` in `runtime/adapters/ai-providers/index.mjs`): merges from the Community Edition then rarely conflict. When a commercial feature needs a new extension point, add the extension point to the Community Edition.
- Code moves one way only: Community Edition to commercial edition. A fix found in the commercial edition is made again in the Community Edition (or cherry-picked, only when it touches nothing private), never by merging `kelvyron-pro` into `kelvyron`.
- The name and logos are the maintainer's in both editions ([TRADEMARKS.md](../TRADEMARKS.md)).
