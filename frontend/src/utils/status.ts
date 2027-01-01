// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { VerificationStatus } from '../types/domain';
import { N_, tr } from '../i18n';

export type Tone = 'success' | 'info' | 'warning' | 'danger' | 'neutral' | 'workflow' | 'unknown';

const TONES: Record<string, Tone> = {
  // verification
  PASS: 'success', FAIL: 'danger', SKIP: 'neutral', UNKNOWN: 'unknown',
  // task lifecycle
  DRAFT: 'neutral', READY: 'info', BLOCKED: 'warning', RUNNING: 'workflow', REVIEW: 'warning',
  COMPLETED: 'success', FAILED: 'danger', CANCELLED: 'neutral',
  // workflow run
  PENDING: 'warning',
  // mission not started yet
  AWAITING_APPROVAL: 'warning',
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

/**
 * Status codes in words (humanize(code)), English, marked for translation: a badge shows
 * tr(humanize(code)), so a word listed here reads in the interface language; any other code stays
 * as humanize writes it.
 */
export const STATUS_WORDS: readonly string[] = [
  N_('Draft'), N_('Ready'), N_('Blocked'), N_('Running'), N_('Review'), N_('Completed'), N_('Failed'),
  N_('Cancelled'), N_('Pending'), N_('Approved'), N_('Rejected'), N_('Revoked'), N_('Consumed'), N_('Expired'),
  N_('Read only'), N_('Local write'), N_('Sensitive'), N_('Destructive'), N_('External'), N_('Verified'), N_('Unverified'),
  N_('Deprecated'), N_('Available'), N_('Unavailable'), N_('Not configured'), N_('Authenticated'), N_('Not authenticated'), N_('Not required'),
  N_('Active'), N_('Idle'), N_('Inactive'), N_('Archived'), N_('Succeeded'), N_('Interrupted'), N_('Timed out'), N_('Awaiting approval'),
  N_('Aborted'), N_('Collected'), N_('Met'), N_('Not met'), N_('Info'), N_('Warning'), N_('Error'), N_('Critical'),
  N_('Demo'), N_('Software project'), N_('Business project'), N_('Startup project'), N_('Documentation project'), N_('Infrastructure project'), N_('Mixed project'),
  N_('Empty workspace'), N_('Unknown project'), N_('Generic mode'), N_('Project mode'), N_('Startup mode'), N_('Custom mode'),
];

/** The kind of a task (its `type`) in words: English, marked for translation; another kind stays as written. */
const TASK_KINDS: Record<string, string> = {
  planning: N_('Planning'), breakdown: N_('Task breakdown'), materialize: N_('Task creation'), gate: N_('Decision step'),
  analysis: N_('Analysis'), research: N_('Research'), document: N_('Written document'), deliverable: N_('Written document'), review: N_('Review of a result'),
  implementation: N_('Code change'), 'code-change': N_('Code change'), 'test-fix': N_('Test correction'), refactor: N_('Refactoring'), operation: N_('Operation'),
  'code-review': N_('Code review'), validation: N_('Checks'), consolidation: N_('Findings put together'),
};
export const taskKind = (type: string): string => (Object.hasOwn(TASK_KINDS, type) ? tr(TASK_KINDS[type]) : type);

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
