# Editions

KELVYRON comes in two editions built from the same core.

| | Community Edition | Commercial Edition |
|---|---|---|
| Repository | `kelvyron`, public (this repository) | `kelvyron-pro`, private |
| Content | the core | the core, plus features of the commercial edition |
| License | GNU AGPL, version 3 or later | the maintainer's commercial license |
| Contributions | open, under the [Contributor License Agreement](../CLA.md) | the maintainer only |
| Web UI notice | "Community Edition · Free software, AGPL-3.0-or-later · Source code" | "Commercial Edition" |

The commercial edition is available from the maintainer. This repository contains only the Community Edition.

The web UI tells which edition it is from `license` in the root `package.json` (`frontend/src/app/source.ts`): an AGPL license is the Community Edition and shows the source link (`repository`); any other license is the commercial edition.

## Why it is allowed

The maintainer owns the copyright on the core, and every contributor grants the maintainer, through the CLA, the right to use their contributions under other licenses too. So the same code can be published under the AGPL and licensed commercially. In return the CLA commits the maintainer to keep every accepted contribution available under the AGPL.

What can never go into the commercial edition: code someone contributed without signing the CLA, and third-party code under the GPL or AGPL. Third-party code under permissive licenses (MIT, ISC, BSD, Apache-2.0) is fine in both, with its notice.
