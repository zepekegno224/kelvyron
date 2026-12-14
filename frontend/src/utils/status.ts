// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { VerificationStatus } from '../types/domain';

export type Tone = 'success' | 'info' | 'warning' | 'danger' | 'neutral' | 'workflow' | 'unknown';

const TONES: Record<string, Tone> = {
  // verification
  PASS: 'success', FAIL: 'danger', SKIP: 'neutral', UNKNOWN: 'unknown',
  // task lifecycle
  DRAFT: 'neutral', READY: 'info', BLOCKED: 'warning', RUNNING: 'workflow', REVIEW: 'warning',
  COMPLETED: 'success', FAILED: 'danger', CANCELLED: 'neutral',
  // workflow run
  PENDING: 'warning',
  // approval status
  APPROVED: 'success', REJECTED: 'danger', REVOKED: 'neutral', CONSUMED: 'neutral', EXPIRED: 'neutral',
  // approval class
  READ_ONLY: 'neutral', LOCAL_WRITE: 'info', SENSITIVE: 'warning', DESTRUCTIVE: 'danger', EXTERNAL: 'warning',
  // knowledge (decisions and memory)
  VERIFIED: 'success', UNVERIFIED: 'warning', DEPRECATED: 'neutral',
  // availability and auth
  AVAILABLE: 'success', UNAVAILABLE: 'danger', NOT_CONFIGURED: 'neutral', AUTHENTICATED: 'success',
  NOT_AUTHENTICATED: 'warning', NOT_REQUIRED: 'neutral',
  // agents and projects
  ACTIVE: 'workflow', IDLE: 'info', INACTIVE: 'neutral', ARCHIVED: 'neutral',
  // severity
  info: 'info', warning: 'warning', error: 'danger', critical: 'danger',
};

export const toneFor = (status: string): Tone => (Object.hasOwn(TONES, status) ? TONES[status] : undefined) ?? 'unknown';

/**
 * Conservative aggregate: any FAIL is FAIL, anything not verified keeps the whole state UNKNOWN.
 * PASS only when every capability was verified and passed.
 */
export function aggregateVerification(statuses: VerificationStatus[]): VerificationStatus {
  if (statuses.length === 0) return 'UNKNOWN';
  if (statuses.includes('FAIL')) return 'FAIL';
  if (statuses.every((s) => s === 'PASS')) return 'PASS';
  return 'UNKNOWN';
}
