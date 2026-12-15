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

  it('a page opened before the sign-in starts its live updates once signed in (it used to give up)', async () => {
    vi.useFakeTimers();
    let signedIn = false;
    const fetchImpl = (async () => (signedIn ? jsonResponse({ available: true, capabilities: { events: true } })
      : jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token or a signed-in session is required.' } }, 401))) as typeof fetch;
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', eventSourceFactory: factory, fetchImpl });
    const states: string[] = [];
    const sub = adapter.subscribe(() => undefined, (s) => states.push(s));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSource.instances).toHaveLength(0);
    expect(states).toContain('reconnecting');
    expect(states).not.toContain('unsupported');
    signedIn = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSource.instances).toHaveLength(1);
    expect(FakeSource.instances[0].url).toContain('/events?projects=all');
    sub.close();
    expect(FakeSource.instances[0].closed).toBe(true);
  });

  it('closing while it waits to try again stops the attempts', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { code: 'UNAVAILABLE', message: 'down' } }, 503));
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', eventSourceFactory: factory, fetchImpl: fetchImpl as unknown as typeof fetch });
    const sub = adapter.subscribe(() => undefined, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    const calls = fetchImpl.mock.calls.length;
    sub.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl.mock.calls.length).toBe(calls);
    expect(FakeSource.instances).toHaveLength(0);
  });

  it('does not open a stream when the runtime does not advertise events', async () => {
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', eventSourceFactory: factory, fetchImpl: (async () => jsonResponse({ available: true, capabilities: { events: false } })) as typeof fetch });
    const state = await new Promise((resolve) => adapter.subscribe(() => undefined, resolve));
    expect(state).toBe('unsupported');
    expect(FakeSource.instances).toHaveLength(0);
  });
});
