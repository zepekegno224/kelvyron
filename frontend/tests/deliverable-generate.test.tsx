// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Generating the publication document of a deliverable version from the web UI (PDF or HTML) and
// saving it: adapter call, the Generate buttons and when they are offered. Backend is a route table.
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { ExportDownloads } from '../src/components/shared/ExportDownloads';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { OperationUnavailableError } from '../src/services/api/errors';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { fakeHttp, jsonResponse } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '0.1.0', capabilities: { events: true, webAuth: true, deliverableExport: true } };
const SHA = 'b'.repeat(64);
const dlv = (status: string, exports: unknown[] = []) => ({
  id: 'dlv-live-1', name: 'Live plan', kind: null, status, latestVersion: 2, taskId: 'task-sd-plan', taskTitle: 'Plan', workflowRunId: null, stageKey: null, projectId: 'p',
  producedBy: 'tech-lead', missionId: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z',
  versions: [{ version: 2, status, createdAt: '2026-12-02T10:00:00Z', producedBy: 'tech-lead', missionId: null, summary: null, contentType: 'text/markdown', sizeBytes: null, sha256: null, exports }],
});

function harness(routes: Record<string, unknown | ((init?: RequestInit, path?: string) => Response)>, { session = HUMAN, status = STATUS }: { session?: unknown; status?: unknown } = {}) {
  const http = fakeHttp({ '/runtime/status': status, '/session': session, ...routes });
  const posts = () => http.fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String((i as RequestInit).body)), headers: (i as RequestInit).headers as Record<string, string> }));
  return { ...http, posts };
}
const wrap = (adapter: HttpRuntimeAdapter | DemoRuntimeAdapter) => render(<MemoryRouter><RuntimeProvider adapter={adapter}><ExportDownloads id="dlv-live-1" version={2} /></RuntimeProvider></MemoryRouter>);

function captureSaves() {
  const clicks: string[] = [];
  const origCreate = URL.createObjectURL; const origRevoke = URL.revokeObjectURL; const click = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = () => 'blob:test'; URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { clicks.push(this.download); };
  return { clicks, restore: () => { URL.createObjectURL = origCreate; URL.revokeObjectURL = origRevoke; HTMLAnchorElement.prototype.click = click; } };
}

describe('deliverable document generation', () => {
  it('the adapter posts format and draft with its own intent and the CSRF token; bad input sends nothing', async () => {
    const { adapter, posts } = harness({
      '/deliverables/dlv-live-1/versions/2/export': () => jsonResponse({ name: 'live-plan-v2-draft.pdf', format: 'pdf', draft: true, approved: false, sizeBytes: 900, fallback: null, extra: 'x' }, 201),
    });
    expect(await adapter.generateDeliverableExport('dlv-live-1', 2, 'pdf', true)).toEqual({ name: 'live-plan-v2-draft.pdf', format: 'pdf', draft: true, approved: false, sizeBytes: 900, fallback: null });
    const [p] = posts();
    expect(p.path).toBe('/deliverables/dlv-live-1/versions/2/export');
    expect(p.body).toEqual({ format: 'pdf', draft: true });
    expect(p.headers['X-Bootstrap-Intent']).toBe('deliverable-export');
    expect(p.headers['X-CSRF-Token']).toBe(CSRF);
    const bad = await Promise.allSettled([adapter.generateDeliverableExport('dlv-../x', 2, 'pdf', false), adapter.generateDeliverableExport('dlv-live-1', 0, 'pdf', false),
      adapter.generateDeliverableExport('dlv-live-1', 2, 'exe' as 'pdf', false)]);
    for (const r of bad) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(OperationUnavailableError);
    expect(posts()).toHaveLength(1);
  });

  it('a version that is not approved is generated as a working draft, then saved', async () => {
    let generated = false;
    const { adapter, posts } = harness({
      '/deliverables/dlv-live-1': () => jsonResponse(dlv('DRAFT', generated ? [{ name: 'live-plan-v2-draft.pdf', format: 'pdf', draft: true, sizeBytes: 900, sha256: SHA, exportedAt: '2026-12-03T10:00:00Z' }] : [])),
      '/deliverables/dlv-live-1/versions/2/export': () => { generated = true; return jsonResponse({ name: 'live-plan-v2-draft.pdf', format: 'pdf', draft: true, approved: false, sizeBytes: 900, fallback: null }, 201); },
      '/deliverables/dlv-live-1/versions/2/exports/live-plan-v2-draft.pdf': () => new Response('%PDF-1.7 fake', { status: 200, headers: { 'content-type': 'application/pdf' } }),
    });
    const saves = captureSaves();
    try {
      wrap(adapter);
      const gen = await screen.findByTestId('deliverable-generate');
      expect(gen).toHaveTextContent('Generate a working draft (this version is not approved)');
      await userEvent.setup().click(within(gen).getByRole('button', { name: 'Generate PDF' }));
      await waitFor(() => expect(saves.clicks).toEqual(['live-plan-v2-draft.pdf']));
      expect(posts()[0].body).toEqual({ format: 'pdf', draft: true });
      expect(await screen.findByRole('button', { name: /Download.*PDF, working draft/ })).toBeInTheDocument();
    } finally { saves.restore(); }
  });

  it('an approved version is generated without the draft mark; a refusal is shown', async () => {
    const { adapter, posts } = harness({
      '/deliverables/dlv-live-1': dlv('APPROVED'),
      '/deliverables/dlv-live-1/versions/2/export': () => jsonResponse({ error: { code: 'BUSY', message: 'Another document is being generated. Try again in a moment.' } }, 409),
    });
    wrap(adapter);
    const gen = await screen.findByTestId('deliverable-generate');
    expect(gen).toHaveTextContent('Generate the document');
    await userEvent.setup().click(within(gen).getByRole('button', { name: 'Generate HTML' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The document could not be generated');
    expect(posts()[0].body).toEqual({ format: 'html', draft: false });
  });

  it('not offered with the read-only token, without the capability, or in demo mode', async () => {
    for (const opts of [{ session: TOKEN_SESSION }, { status: { ...STATUS, capabilities: { events: true } } }]) {
      const { adapter } = harness({ '/deliverables/dlv-live-1': dlv('DRAFT') }, opts);
      const { unmount } = wrap(adapter);
      await waitFor(() => expect(adapter).toBeTruthy());
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByTestId('deliverable-generate')).toBeNull();
      unmount();
    }
    const { unmount } = wrap(new DemoRuntimeAdapter());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('deliverable-generate')).toBeNull();
    unmount();
  });
});
