// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ConnectionState, EventSubscription } from '../api/adapter';
import { isRuntimeEventType, type RuntimeEvent } from '../../types/events';

const MAX_BACKOFF_MS = 30_000;

/** SSE client with bounded exponential reconnection. Only used when the backend advertises events. */
export function connectEventStream(
  url: string,
  onEvent: (event: RuntimeEvent) => void,
  onState: (state: ConnectionState) => void,
  factory: (url: string) => EventSource = (u) => new EventSource(u, { withCredentials: true }),
): EventSubscription {
  let source: EventSource | null = null;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const open = () => {
    onState(attempt === 0 ? 'connecting' : 'reconnecting');
    source = factory(url);
    source.onopen = () => { attempt = 0; onState('open'); };
    source.onmessage = (message) => {
      const event = parseEvent(message.data);
      if (event) onEvent(event);
    };
    source.onerror = () => {
      source?.close();
      if (closed) return;
      attempt += 1;
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 5));
      onState('reconnecting');
      timer = setTimeout(open, delay);
    };
  };
  open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      source?.close();
    },
  };
}

export function parseEvent(data: unknown): RuntimeEvent | null {
  if (typeof data !== 'string' || data.length > 64_000) return null;
  try {
    const raw = JSON.parse(data) as Record<string, unknown>;
    if (!isRuntimeEventType(raw.type) || typeof raw.id !== 'string' || typeof raw.at !== 'string') return null;
    return {
      id: raw.id, type: raw.type, at: raw.at,
      subject: typeof raw.subject === 'string' ? raw.subject : null,
      data: raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : {},
    };
  } catch {
    return null;
  }
}
