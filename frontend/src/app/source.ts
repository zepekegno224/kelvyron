// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// License and source of this build (AGPL-3.0 section 13). The URL is set at build time from
// "repository" in the root package.json (vite.config.ts); empty when none is set.
declare const __KELVYRON_SOURCE_URL__: string | undefined;

export const LICENSE_ID = 'AGPL-3.0-or-later';
export const SOURCE_URL: string = typeof __KELVYRON_SOURCE_URL__ === 'string' ? __KELVYRON_SOURCE_URL__ : '';
