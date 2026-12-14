// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Typed real-time event contract. See docs/frontend-api-contract.md.
// GET /api/v1/events (cycle 2.15) streams these when capabilities.events is true; mission.output
// lines are only sent on a stream opened for one mission (?mission=ID).
export const RUNTIME_EVENT_TYPES = [
  'runtime.status.changed',
  'agent.started',
  'agent.completed',
  'agent.failed',
  'task.created',
  'task.status.changed',
  'workflow.started',
  'workflow.progress.changed',
  'workflow.completed',
  'approval.requested',
  'approval.resolved',
  'security.alert.created',
  'provider.status.changed',
  'mission.output',
  // Cycle 2.17: progress of AI-executor runs (provider, model, attempt, status).
  'execution.started',
  'execution.progress',
  'execution.finished',
  // Workspaces: another project of the runtime changed (its id only), on a stream opened with projects=all.
  'projects.changed',
] as const;
export type RuntimeEventType = (typeof RUNTIME_EVENT_TYPES)[number];

export interface RuntimeEvent {
  id: string;
  type: RuntimeEventType;
  at: string;
  subject: string | null;
  /** Untrusted payload. Rendered as text only. */
  data: Record<string, unknown>;
}

export function isRuntimeEventType(value: unknown): value is RuntimeEventType {
  return typeof value === 'string' && (RUNTIME_EVENT_TYPES as readonly string[]).includes(value);
}
