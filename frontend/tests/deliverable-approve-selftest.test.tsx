// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Approving a deliverable version from the web UI with a passkey (the binding is checked before the
// passkey prompt) and running the isolation self-test from the Security page, with the reminder of
// its 7-day validity. Fake authenticator, route table.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { ExportDownloads } from '../src/components/shared/ExportDownloads';
import { SecurityPage } from '../src/pages/SecurityPage';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { OperationUnavailableError } from '../src/services/api/errors';
import { bindingDigest } from '../src/services/auth/webauthn';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { DeliverableApprovalBinding } from '../src/types/domain';
import { jsonResponse } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '0.1.0', capabilities: { events: true, webAuth: true, deliverableExport: true, deliverableApproval: true, securitySelfTest: true } };
const SHA = 'c'.repeat(64);
const dlv = (status: string) => ({
  id: 'dlv-live-1', name: 'Live plan', kind: null, status, latestVersion: 2, taskId: 'task-sd-plan', taskTitle: 'Plan', workflowRunId: null, stageKey: null, projectId: 'p',
  producedBy: 'tech-lead', missionId: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z',
  versions: [{ version: 2, status, createdAt: '2026-12-02T10:00:00Z', producedBy: 'tech-lead', missionId: null, summary: null, contentType: 'text/markdown', sizeBytes: null, sha256: SHA, exports: [] }],
});
const binding = (over: Partial<Omit<DeliverableApprovalBinding, 'deliverable'>> & { deliverable?: Partial<DeliverableApprovalBinding['deliverable']> } = {}): DeliverableApprovalBinding => ({
  v: 1, kind: 'bootstrap.web.deliverable-approval', rpId: 'localhost', nonce: 'n'.repeat(43), issuedAt: '2026-12-16T10:00:00Z', notAfter: '2026-12-16T10:05:00Z',
  action: 'deliverable.approve', note: '', ...over,
  deliverable: { id: 'dlv-live-1', slug: 'live-plan', version: 2, name: 'Live plan', contentSha256: SHA, ...(over.deliverable ?? {}) },
});

function live(routes: Record<string, unknown>, { session = HUMAN, status = STATUS }: { session?: unknown; status?: unknown } = {}) {
  const passkeys = { create: vi.fn(async () => ({ id: 'n', response: {} })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const all: Record<string, unknown> = { '/runtime/status': status, '/session': session, ...routes };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = all[path] ?? all[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit) => Response)(init) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys: passkeys as never });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => i?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String(i!.body)), headers: i!.headers as Record<string, string> }));
  return { adapter, passkeys, posts };
}
const options = async (b: DeliverableApprovalBinding, challenge?: string) => jsonResponse({ stepUpId: b.nonce, binding: b, publicKey: { challenge: challenge ?? await bindingDigest(b), rpId: 'localhost', allowCredentials: [] } });
const wrap = (adapter: HttpRuntimeAdapter | DemoRuntimeAdapter, node: React.ReactNode) => render(<MemoryRouter><RuntimeProvider adapter={adapter}>{node}</RuntimeProvider></MemoryRouter>);

describe('deliverable approval from the web UI', () => {
  it('checks the binding before the passkey prompt, then posts the assertion with its own intent', async () => {
    const b = binding({ note: 'ok for release' });
    const { adapter, passkeys, posts } = live({
      '/deliverables/dlv-live-1/versions/2/approve/options': () => options(b) as unknown as Response,
      '/deliverables/dlv-live-1/versions/2/approve': { id: 'dlv-live-1', slug: 'live-plan', version: 2, status: 'APPROVED', approvedBy: 'owner', approvedAt: '2026-12-16T10:01:00Z' },
    });
    const p = await adapter.prepareDeliverableApproval('dlv-live-1', 2, { sha256: SHA }, '  ok for release ');
    expect(p.digestVerified).toBe(true);
    expect(passkeys.get).not.toHaveBeenCalled();
    await adapter.confirmDeliverableApproval(p);
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    const [o, a] = posts();
    expect(o.path).toBe('/deliverables/dlv-live-1/versions/2/approve/options');
    expect(o.body).toEqual({ note: 'ok for release' });
    expect(o.headers['X-Bootstrap-Intent']).toBe('deliverable-approval');
    expect(o.headers['X-CSRF-Token']).toBe(CSRF);
    expect(a.path).toBe('/deliverables/dlv-live-1/versions/2/approve');
    expect(a.body).toMatchObject({ note: 'ok for release', stepUpId: b.nonce, assertion: { id: 'cred' } });
    expect(a.headers['X-Bootstrap-Intent']).toBe('deliverable-approval');
  });

  it('a binding for other content, another version, another note or a wrong challenge is never signed', async () => {
    const cases: Array<[DeliverableApprovalBinding, string | undefined]> = [
      [binding({ deliverable: { contentSha256: 'd'.repeat(64) } }), undefined],
      [binding({ deliverable: { version: 3 } }), undefined],
      [binding({ note: 'something else' }), undefined],
      [binding(), 'x'.repeat(43)],
    ];
    for (const [b, challenge] of cases) {
      const { adapter, passkeys, posts } = live({ '/deliverables/dlv-live-1/versions/2/approve/options': () => options(b, challenge) as unknown as Response });
      const p = await adapter.prepareDeliverableApproval('dlv-live-1', 2, { sha256: SHA }, '');
      expect(p.digestVerified).toBe(false);
      await expect(adapter.confirmDeliverableApproval(p)).rejects.toBeInstanceOf(OperationUnavailableError);
      expect(passkeys.get).not.toHaveBeenCalled();
      expect(posts()).toHaveLength(1);
    }
    const { adapter, posts } = live({});
    await expect(adapter.prepareDeliverableApproval('dlv-../x', 2, { sha256: SHA }, '')).rejects.toBeInstanceOf(OperationUnavailableError);
    await expect(adapter.prepareDeliverableApproval('dlv-live-1', 0, { sha256: SHA }, '')).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(posts()).toHaveLength(0);
  });

  it('the Approve button approves with the note, then the version shows as approved', async () => {
    let approved = false;
    const b = binding({ note: 'go' });
    const { adapter, passkeys } = live({
      '/deliverables/dlv-live-1': () => jsonResponse(dlv(approved ? 'APPROVED' : 'DRAFT')),
      '/deliverables/dlv-live-1/versions/2/approve/options': () => options(b) as unknown as Response,
      '/deliverables/dlv-live-1/versions/2/approve': () => { approved = true; return jsonResponse({ id: 'dlv-live-1', slug: 'live-plan', version: 2, status: 'APPROVED', approvedBy: 'owner', approvedAt: '2026-12-16T10:01:00Z' }); },
    });
    wrap(adapter, <ExportDownloads id="dlv-live-1" version={2} />);
    const box = await screen.findByTestId('deliverable-approve');
    const user = userEvent.setup();
    await user.type(within(box).getByRole('textbox', { name: 'Approval note (optional)' }), 'go');
    await user.click(within(box).getByRole('button', { name: 'Approve version 2' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Version 2 is approved');
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('deliverable-approve')).toBeNull());
    expect(await screen.findByTestId('deliverable-generate')).toHaveTextContent('Generate the document');
  });

  it('a refusal (content changed) is shown and nothing is approved', async () => {
    const { adapter } = live({
      '/deliverables/dlv-live-1': dlv('DRAFT'),
      '/deliverables/dlv-live-1/versions/2/approve/options': () => jsonResponse({ error: { code: 'INTEGRITY', message: 'changed' } }, 409),
    });
    wrap(adapter, <ExportDownloads id="dlv-live-1" version={2} />);
    await userEvent.setup().click(within(await screen.findByTestId('deliverable-approve')).getByRole('button', { name: 'Approve version 2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The content of this version changed after it was produced');
  });

  it('not offered for an approved version, with the read-only token, without the capability, or in demo mode', async () => {
    const cases: Array<[unknown, { session?: unknown; status?: unknown }]> = [
      [dlv('APPROVED'), {}], [dlv('DRAFT'), { session: TOKEN_SESSION }], [dlv('DRAFT'), { status: { ...STATUS, capabilities: { ...STATUS.capabilities, deliverableApproval: false } } }],
    ];
    for (const [d, opts] of cases) {
      const { adapter } = live({ '/deliverables/dlv-live-1': d }, opts);
      const { unmount } = wrap(adapter, <ExportDownloads id="dlv-live-1" version={2} />);
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByTestId('deliverable-approve')).toBeNull();
      unmount();
    }
    const { unmount } = wrap(new DemoRuntimeAdapter(), <ExportDownloads id="dlv-live-1" version={2} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('deliverable-approve')).toBeNull();
    unmount();
  });
});

describe('isolation self-test from the Security page', () => {
  const report = (selfTestAt: string | null) => ({ capabilities: [], knownVulnerabilities: [], residualRisks: [], selfTestAt });
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const DAY = 24 * 3600 * 1000;

  it('reminds of the 7-day validity: valid, expiring soon, expired, never run', async () => {
    for (const [at, state] of [[ago(DAY), 'valid'], [ago(6.5 * DAY), 'soon'], [ago(8 * DAY), 'expired'], [null, 'never']] as const) {
      const { adapter } = live({ '/security/report': report(at) });
      const { unmount } = wrap(adapter, <SecurityPage />);
      expect(await screen.findByTestId('self-test-panel')).toHaveAttribute('data-state', state);
      unmount();
    }
  });

  it('runs the self-test with its own intent, shows the result and reloads the report', async () => {
    let at: string | null = null;
    const { adapter, posts, passkeys } = live({
      '/security/report': () => jsonResponse(report(at)),
      '/security/self-test': () => { at = new Date().toISOString(); return jsonResponse({ at, recorded: true, detail: null, results: { 'filesystem-isolation': 'PASS', 'network-isolation': 'PASS', 'bad key!': 'PASS', 'process-isolation': 'WHAT' } }); },
    });
    wrap(adapter, <SecurityPage />);
    const panel = await screen.findByTestId('self-test-panel');
    expect(panel).toHaveAttribute('data-state', 'never');
    await userEvent.setup().click(await within(panel).findByRole('button', { name: 'Run the isolation self-test' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Self-test finished: 2 of 2 checks passed.');
    await waitFor(() => expect(screen.getByTestId('self-test-panel')).toHaveAttribute('data-state', 'valid'));
    const [p] = posts();
    expect(p.path).toBe('/security/self-test');
    expect(p.headers['X-Bootstrap-Intent']).toBe('security-self-test');
    expect(p.headers['X-CSRF-Token']).toBe(CSRF);
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('no button with the read-only token or without the capability; a refusal is shown', async () => {
    for (const opts of [{ session: TOKEN_SESSION }, { status: { ...STATUS, capabilities: { ...STATUS.capabilities, securitySelfTest: false } } }]) {
      const { adapter } = live({ '/security/report': report(null) }, opts);
      const { unmount } = wrap(adapter, <SecurityPage />);
      await screen.findByTestId('self-test-panel');
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('button', { name: 'Run the isolation self-test' })).toBeNull();
      unmount();
    }
    const { adapter } = live({ '/security/report': report(null), '/security/self-test': () => jsonResponse({ error: { code: 'BUSY', message: 'A self-test is already running.' } }, 409) });
    wrap(adapter, <SecurityPage />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Run the isolation self-test' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The self-test could not run');
  });
});
