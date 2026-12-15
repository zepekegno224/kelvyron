// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Edition, license and source of this build (AGPL-3.0 section 13). Set at build time from "license"
// and "repository" in the root package.json (vite.config.ts). The Community Edition is the build
// whose license is the AGPL; any other license is the commercial edition (docs/editions.md).
import { N_ } from '../i18n';

declare const __KELVYRON_SOURCE_URL__: string | undefined;
declare const __KELVYRON_LICENSE__: string | undefined;

export const LICENSE_ID: string = typeof __KELVYRON_LICENSE__ === 'string' && __KELVYRON_LICENSE__ ? __KELVYRON_LICENSE__ : 'AGPL-3.0-or-later';
export const COMMUNITY = /^AGPL-3\.0(-only|-or-later)?$/.test(LICENSE_ID);
/** English, translated with tr() where it is shown. */
export const EDITION = COMMUNITY ? N_('Community Edition') : N_('Commercial Edition');
export const SOURCE_URL: string = COMMUNITY && typeof __KELVYRON_SOURCE_URL__ === 'string' ? __KELVYRON_SOURCE_URL__ : '';
