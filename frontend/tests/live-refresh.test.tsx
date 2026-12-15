// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { FALLBACK_REFRESH_MS, RuntimeProvider, useRuntime } from '../src/app/providers';
import type { ConnectionState, RuntimeAdapter } from '../src/services/api/adapter';

function Revision() { const { revision } = useRuntime(); return <span data-testid="revision">{revision}</span>; }
function live() {
  let setState: (s: ConnectionState) => void = () => undefined;
  const adapter = { mode: 'live', subscribe: (_onEvent: unknown, onState: (s: ConnectionState) => void) => { setState = onState; return { close() {} }; } } as unknown as RuntimeAdapter;
  render(<RuntimeProvider adapter={adapter}><Revision /></RuntimeProvider>);
  return { state: (s: ConnectionState) => act(() => setState(s)), revision: () => Number(screen.getByTestId('revision').textContent) };
}
afterEach(() => vi.useRealTimers());

describe('pages refresh without a live stream', () => {
  it('every 30 seconds while the stream is not open, never while it is', async () => {
    vi.useFakeTimers();
    const p = live();
    p.state('reconnecting');
    await act(async () => { vi.advanceTimersByTime(FALLBACK_REFRESH_MS * 2); });
    expect(p.revision()).toBe(2);
    p.state('open');
    const atOpen = p.revision();
    expect(atOpen).toBe(3);
    await act(async () => { vi.advanceTimersByTime(FALLBACK_REFRESH_MS * 3); });
    expect(p.revision()).toBe(atOpen);
  });

  it('a runtime without events is refreshed too', async () => {
    vi.useFakeTimers();
    const p = live();
    p.state('unsupported');
    await act(async () => { vi.advanceTimersByTime(FALLBACK_REFRESH_MS); });
    expect(p.revision()).toBe(1);
  });
});
