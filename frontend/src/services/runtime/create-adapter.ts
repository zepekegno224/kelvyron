// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { RuntimeAdapter } from '../api/adapter';
import { HttpRuntimeAdapter } from '../api/http-adapter';
import { DemoRuntimeAdapter } from '../demo/demo-adapter';

/**
 * Mode is fixed at build or start time (VITE_BOOTSTRAP_MODE), never toggled from the browser,
 * so demonstration data cannot be confused with a production session.
 */
export function createAdapter(env: { VITE_BOOTSTRAP_MODE?: string; VITE_BOOTSTRAP_API_BASE?: string } = import.meta.env): RuntimeAdapter {
  if (env.VITE_BOOTSTRAP_MODE === 'demo') return new DemoRuntimeAdapter();
  const base = env.VITE_BOOTSTRAP_API_BASE ?? '/api/v1';
  if (!base.startsWith('/')) throw new Error('VITE_BOOTSTRAP_API_BASE must be a same-origin path such as /api/v1');
  return new HttpRuntimeAdapter({ baseUrl: base });
}
