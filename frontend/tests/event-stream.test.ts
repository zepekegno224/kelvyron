// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectEventStream, parseEvent } from '../src/services/events/event-stream';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { jsonResponse } from './helpers';

class FakeSource {
  static instances: FakeSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeSource.instances.push(this); }
  close() { this.closed = true; }
}
const factory = (url: string) => new FakeSource(url) as unknown as EventSource;

afterEach(() => { FakeSource.instances = []; vi.useRealTimers(); });

describe('event stream', () => {
  it('accepts only contract event types', () => {
    expect(parseEvent(JSON.stringify({ id: '1', type: 'task.created', at: 'x', data: {} }))?.type).toBe('task.created');
    expect(parseEvent(JSON.stringify({ id: '1', type: 'approval.granted.by.frontend', at: 'x' }))).toBeNull();
    expect(parseEvent('not json')).toBeNull();
  });

  it('reconnects with backoff after an error and delivers events', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const states: string[] = [];
    const sub = connectEventStream('/api/v1/events', (e) => events.push(e.type), (s) => states.push(s), factory);
    FakeSource.instances[0].onopen!();
    FakeSource.instances[0].onmessage!({ data: JSON.stringify({ id: '1', type: 'workflow.started', at: 'now' }) });
    FakeSource.instances[0].onerror!();
    expect(states).toContain('reconnecting');
    vi.advanceTimersByTime(2000);
    expect(FakeSource.instances).toHaveLength(2);
    sub.close();
    expect(FakeSource.instances[1].closed).toBe(true);
    expect(events).toEqual(['workflow.started']);
  });

  it('does not open a stream when the runtime does not advertise events', async () => {
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', eventSourceFactory: factory, fetchImpl: (async () => jsonResponse({ available: true, capabilities: { events: false } })) as typeof fetch });
    const state = await new Promise((resolve) => adapter.subscribe(() => undefined, resolve));
    expect(state).toBe('unsupported');
    expect(FakeSource.instances).toHaveLength(0);
  });
});
