// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { randomBytes, createHash } from 'node:crypto';

export const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
export const sha256 = (data) => createHash('sha256').update(typeof data === 'string' ? data : JSON.stringify(data)).digest('hex');
export const now = () => new Date().toISOString();

// Deterministic JSON (sorted keys) so hashes and idempotency keys are stable.
// Same output as a recursive sorted-key serializer, using the native serializer with a key-sorting
// replacer (much faster on large collections).
const sortKeys = (_k, v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const out = {};
  for (const k of Object.keys(v).sort()) out[k] = v[k];
  return out;
};
export function canonical(value) { return JSON.stringify(value, sortKeys); }
export const idempotencyKey = (...parts) => sha256(canonical(parts)).slice(0, 32);
