// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_KELVYRON_MODE?: 'demo' | 'live';
  readonly VITE_KELVYRON_API_BASE?: string;
  /** Former names, still read. */
  readonly VITE_BOOTSTRAP_MODE?: 'demo' | 'live';
  readonly VITE_BOOTSTRAP_API_BASE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
