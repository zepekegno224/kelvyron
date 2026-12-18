// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { RuntimeAdapter } from '../api/adapter';
import { HttpRuntimeAdapter } from '../api/http-adapter';
import { DemoRuntimeAdapter } from '../demo/demo-adapter';

type BuildEnv = { VITE_KELVYRON_MODE?: string; VITE_KELVYRON_API_BASE?: string };

/**
 * Mode is fixed at build or start time (VITE_KELVYRON_MODE), never toggled from the browser,
 * so demonstration data cannot be confused with a production session.
 */
export function createAdapter(env: BuildEnv = import.meta.env): RuntimeAdapter {
  const mode = env.VITE_KELVYRON_MODE;
  if (mode === 'demo') return new DemoRuntimeAdapter();
  const base = env.VITE_KELVYRON_API_BASE || '/api/v1';
  if (!base.startsWith('/')) throw new Error('VITE_KELVYRON_API_BASE must be a same-origin path such as /api/v1');
  return new HttpRuntimeAdapter({ baseUrl: base });
}
