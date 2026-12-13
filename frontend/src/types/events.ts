// Typed real-time event contract. See docs/frontend-api-contract.md.
// The Bootstrap Runtime does not emit these yet; the transport is only used when the
// backend advertises capabilities.events = true.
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
