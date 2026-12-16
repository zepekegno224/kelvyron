// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Sign-in page, approval decision dialog with passkey step-up, mission console.
// The authenticator is a fake (no browser WebAuthn in jsdom); the backend is a route table.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { b64urlDecode, b64urlEncode, bindingDigest, canonical } from '../src/services/auth/webauthn';
import { safeNext } from '../src/pages/LoginPage';
import { pageNavigation } from '../src/app/workspace';
import type { DecisionBinding } from '../src/types/domain';
import { jsonResponse, renderApp, TEST_PROJECT } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: true, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false } };
const APPROVAL = { id: 'apr-1', status: 'PENDING', action: 'git.push', class: 'EXTERNAL', target: 'origin/main', environment: 'local', scope: 'origin/main', requestedBy: 'senior-engineer', requestedAt: '2026-12-12T08:00:00Z', integrity: 'VALID' };

class FakeSource {
  static instances: FakeSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) { FakeSource.instances.push(this); }
  close() { this.closed = true; }
}
afterEach(() => { FakeSource.instances = []; });

type Route = unknown | ((init?: RequestInit, path?: string) => Response);
function live(routes: Record<string, Route>, passkeys = { create: vi.fn(async () => ({ id: 'new-cred', response: { clientDataJSON: 'a', attestationObject: 'b' } })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) }) {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = routes[path] ?? routes[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit, p?: string) => Response)(init, path) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys, eventSourceFactory: (u) => new FakeSource(u) as unknown as EventSource });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST').map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String((i as RequestInit).body)), headers: (i as RequestInit).headers as Record<string, string> }));
  return { adapter, fetchImpl, passkeys, posts };
}

describe('browser WebAuthn helpers', () => {
  it('canonical JSON and the binding digest match the runtime (sorted keys, SHA-256, base64url)', async () => {
    const binding = { v: 1, kind: 'bootstrap.web.decision', rpId: 'localhost', nonce: 'n', issuedAt: 'a', notAfter: 'b', decision: 'REJECT', approval: { id: 'apr-1', action: 'x', target: 'y', environment: 'local', scope: 'y', class: 'SENSITIVE', context: null }, grant: null, reason: 'r' } as DecisionBinding;
    expect(canonical({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe('{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
    // Independent expectation: the runtime's canonical text, hashed with Web Crypto.
    const text = '{"approval":{"action":"x","class":"SENSITIVE","context":null,"environment":"local","id":"apr-1","scope":"y","target":"y"},"decision":"REJECT","grant":null,"issuedAt":"a","kind":"bootstrap.web.decision","nonce":"n","notAfter":"b","reason":"r","rpId":"localhost","v":1}';
    expect(canonical(binding)).toBe(text);
    const expected = b64urlEncode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    expect(await bindingDigest(binding)).toBe(expected);
    expect(b64urlEncode(b64urlDecode('AQID_-8'))).toBe('AQID_-8');
    expect(() => b64urlDecode('a+b/')).toThrow();
  });

  it('follows only same-app paths after sign-in', () => {
    expect(safeNext('/approvals?id=apr-1')).toBe('/approvals?id=apr-1');
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil', 'javascript:alert(1)', null]) expect(safeNext(bad)).toBe('/');
  });
});

describe('sign-in page', () => {
  it('signs in with a passkey and follows the next path', async () => {
    const user = userEvent.setup();
    let session: unknown = TOKEN_SESSION;
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': () => jsonResponse(session),
      '/auth/status': { mode: 'in-process', rpId: 'localhost', enrolled: true, enrollmentOpen: false, totp: false, decisions: true, signedIn: false },
      '/auth/login/options': () => jsonResponse({ loginId: 'L1', publicKey: { challenge: 'L1', rpId: 'localhost', allowCredentials: [] } }),
      '/auth/login': () => { session = HUMAN; return jsonResponse({ session: HUMAN }); },
      '/approvals': [APPROVAL],
    });
    // With workspaces the sign-in page is the server's ("/login"); `next` is a project page, opened by a page load.
    const replace = vi.spyOn(pageNavigation, 'replace').mockImplementation(() => {});
    renderApp(adapter, `/login?next=${encodeURIComponent(`/p/${TEST_PROJECT}/approvals?id=apr-1`)}`, { root: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Sign in with a one-time code' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: /Sign in with a passkey/ }));
    await waitFor(() => expect(passkeys.get).toHaveBeenCalledWith(expect.objectContaining({ challenge: 'L1' })));
    expect(posts().map((p) => p.path)).toEqual(['/auth/login/options', '/auth/login']);
    expect(posts()[1].headers['X-Bootstrap-Intent']).toBe('auth');
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/p/${TEST_PROJECT}/approvals?id=apr-1`));
    replace.mockRestore();
  });

  it('enrolls the first passkey with the one-time code and the passphrase; shows refusals as text', async () => {
    const user = userEvent.setup();
    let fail = true;
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': TOKEN_SESSION,
      '/auth/status': { mode: 'daemon', rpId: 'localhost', enrolled: false, enrollmentOpen: true, totp: true, decisions: true, signedIn: false },
      '/auth/enroll/options': () => (fail ? jsonResponse({ error: { code: 'ENROLLMENT_REFUSED', message: 'wrong enrollment code' } }, 401) : jsonResponse({ enrollId: 'E1', publicKey: { challenge: 'E1', rp: { id: 'localhost' }, user: { id: 'dXNlcg' } } })),
      '/auth/enroll': () => jsonResponse({ credential: { id: 'new-cred' }, session: HUMAN }),
    });
    renderApp(adapter, '/login', { root: true });
    const form = await screen.findByRole('form', { name: 'Enroll a passkey' });
    await user.type(within(form).getByLabelText('Enrollment code'), 'AAAAA-BBBBB');
    await user.type(within(form).getByLabelText('Approver passphrase'), 'correct horse battery staple');
    await user.click(within(form).getByRole('button', { name: 'Create passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/wrong enrollment code/);
    expect(passkeys.create).not.toHaveBeenCalled();
    // TOTP fallback offered because the runtime says it is enabled.
    expect(screen.getByRole('form', { name: 'Sign in with a one-time code' })).toBeInTheDocument();
    fail = false;
    await user.click(within(form).getByRole('button', { name: 'Create passkey' }));
    await waitFor(() => expect(passkeys.create).toHaveBeenCalled());
    const enroll = posts().find((p) => p.path === '/auth/enroll')!;
    expect(enroll.body).toMatchObject({ enrollId: 'E1', code: 'AAAAA-BBBBB', passphrase: 'correct horse battery staple', credential: { id: 'new-cred' } });
  });

  it('demo mode offers no sign-in', async () => {
    renderApp(new DemoRuntimeAdapter(), '/login');
    expect(await screen.findByText(/Demo mode has no sign-in/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /passkey/ })).toBeNull();
  });
});

describe('approval decision dialog', () => {
  async function prepared(binding: DecisionBinding) { return { stepUpId: 'n1', binding, publicKey: { challenge: await bindingDigest(binding), rpId: 'localhost', allowCredentials: [{ type: 'public-key', id: 'Y3JlZA' }] } }; }
  const bindingFor = (over: Partial<DecisionBinding> = {}): DecisionBinding => ({
    v: 1, kind: 'bootstrap.web.decision', rpId: 'localhost', nonce: 'n1', issuedAt: '2026-12-13T10:00:00.000Z', notAfter: '2026-12-13T10:02:00.000Z', decision: 'APPROVE',
    approval: { id: 'apr-1', action: 'git.push', target: 'origin/main', environment: 'local', scope: 'origin/main', class: 'EXTERNAL', context: null },
    grant: { expiresInMinutes: 60, maxUses: 1 }, reason: 'release reviewed', ...over,
  });

  it('shows exactly what will be signed, checks the digest, then confirms with the passkey', async () => {
    const user = userEvent.setup();
    const binding = bindingFor();
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/approvals': [APPROVAL],
      '/approvals/apr-1/decision/options': async () => jsonResponse(await prepared(binding)),
      '/approvals/apr-1/decision': () => jsonResponse({ ...APPROVAL, status: 'APPROVED', decidedBy: 'owner' }),
    });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).queryByTestId('decision-unavailable')).toBeNull());
    await user.type(within(panel).getByRole('textbox'), 'release reviewed');
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    const dialog = await within(panel).findByRole('alertdialog');
    const fields = within(dialog).getByTestId('signed-fields');
    for (const t of ['APPROVE', 'apr-1', 'git.push', 'origin/main', 'EXTERNAL', '60 minutes', 'release reviewed', 'localhost']) expect(fields).toHaveTextContent(t);
    expect(within(dialog).getByTestId('digest-ok')).toBeInTheDocument();
    expect(passkeys.get).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: /Confirm with passkey/ }));
    await waitFor(() => expect(posts().some((p) => p.path === '/approvals/apr-1/decision')).toBe(true));
    expect(passkeys.get).toHaveBeenCalledWith(expect.objectContaining({ challenge: await bindingDigest(binding) }));
    const sent = posts().find((p) => p.path === '/approvals/apr-1/decision')!;
    expect(sent.body).toMatchObject({ decision: 'APPROVE', reason: 'release reviewed', expiresInMinutes: 60, maxUses: 1, stepUpId: 'n1' });
    expect(sent.headers['X-CSRF-Token']).toBe(CSRF);
  });

  // Inside the decision window (a passkey was used less than 15 minutes ago) a SENSITIVE
  // approval needs no typed reason and no passkey prompt: the click on Approve is the confirmation.
  it('inside the decision window, Approve decides at once: default reason, no passkey prompt', async () => {
    const user = userEvent.setup();
    const sensitive = { ...APPROVAL, action: 'agent.execute', target: 'task:task-1', class: 'SENSITIVE' };
    const binding = bindingFor({ approval: { id: 'apr-1', action: 'agent.execute', target: 'task:task-1', environment: 'local', scope: 'task:task-1', class: 'SENSITIVE', context: null }, reason: 'Approved in the web console after review' });
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/approvals': [sensitive],
      '/approvals/apr-1/decision/options': () => jsonResponse({ stepUpId: 'n1', binding, windowed: true }),
      '/approvals/apr-1/decision': () => jsonResponse({ ...sensitive, status: 'APPROVED', decidedBy: 'owner' }),
    });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).queryByTestId('decision-unavailable')).toBeNull());
    expect(within(panel).getByRole('button', { name: 'Reject' })).toBeDisabled();
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByText(/no new prompt/)).toBeInTheDocument();
    expect(within(panel).queryByRole('alertdialog')).toBeNull();
    expect(passkeys.get).not.toHaveBeenCalled();
    const sent = posts().find((p) => p.path === '/approvals/apr-1/decision')!;
    expect(sent.body).toEqual({ decision: 'APPROVE', reason: 'Approved in the web console after review', expiresInMinutes: 60, maxUses: 1, stepUpId: 'n1' });
  });

  it('Approve all: one confirmation for every pending request except destructive ones', async () => {
    const user = userEvent.setup();
    const mk = (id: string, cls: string, action = 'agent.execute') => ({ ...APPROVAL, id, class: cls, action, target: `task:${id}` });
    const list = [mk('apr-a', 'SENSITIVE'), mk('apr-b', 'SENSITIVE'), mk('apr-d', 'DESTRUCTIVE', 'fs.delete')];
    const ap = (id: string) => ({ id, action: 'agent.execute', target: `task:${id}`, environment: 'local', scope: `task:${id}`, class: 'SENSITIVE', context: null });
    const binding = { v: 1, kind: 'bootstrap.web.batch-decision', rpId: 'localhost', nonce: 'n9', issuedAt: 'a', notAfter: 'b', decision: 'APPROVE', approvals: [ap('apr-a'), ap('apr-b')], grant: { expiresInMinutes: 60, maxUses: 1 }, reason: 'Approved together in the web console after review' };
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/approvals': list,
      '/attention': { pendingApprovals: list, pendingTotal: 3, failedChecks: [], failedTotal: 0, truncated: false },
      '/approvals/batch/options': () => jsonResponse({ stepUpId: 'n9', binding, windowed: true }),
      '/approvals/batch/decide': () => jsonResponse({ decided: [{ ...list[0], status: 'APPROVED' }, { ...list[1], status: 'APPROVED' }], workflowsResumed: [] }),
    });
    renderApp(adapter, '/approvals');
    const box = await screen.findByTestId('batch-approve');
    expect(box).toHaveTextContent(/1 other \(destructive/);
    await user.click(within(box).getByRole('button', { name: 'Approve all 2' }));
    expect(await screen.findByTestId('batch-done')).toHaveTextContent(/2 approved \(confirmed by your recent passkey/);
    expect(passkeys.get).not.toHaveBeenCalled();
    const sent = posts().find((p) => p.path === '/approvals/batch/decide')!;
    expect(sent.body).toMatchObject({ ids: ['apr-a', 'apr-b'], stepUpId: 'n9' });
  });

  it('refuses to continue when the runtime prepared something else', async () => {
    const user = userEvent.setup();
    const { adapter, passkeys } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/approvals': [APPROVAL],
      '/approvals/apr-1/decision/options': async () => jsonResponse(await prepared(bindingFor({ grant: { expiresInMinutes: 1440, maxUses: 10 } }))),
    });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).queryByTestId('decision-unavailable')).toBeNull());
    await user.type(within(panel).getByRole('textbox'), 'release reviewed');
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    const dialog = await within(panel).findByRole('alertdialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/does not match/);
    expect(within(dialog).getByRole('button', { name: /Confirm with passkey/ })).toBeDisabled();
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('read-only token: decisions disabled with a sign-in link; no passkey enrolled: disabled with the CLI hint', async () => {
    const { adapter } = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/approvals': [APPROVAL] });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).getByTestId('decision-unavailable')).toHaveTextContent(/Sign in with a passkey/));
    expect(within(panel).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', expect.stringContaining('/login?next='));
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('an approved request offers Revoke only', async () => {
    const { adapter } = live({ '/runtime/status': STATUS, '/session': HUMAN, '/approvals': [{ ...APPROVAL, status: 'APPROVED' }] });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    expect(await within(panel).findByRole('button', { name: 'Revoke' })).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('mission console', () => {
  const MISSION = { id: 'msn-1', taskId: 'task-1', status: 'COLLECTED', provider: 'claude-code', active: false, resumable: true, createdAt: '2026-12-13T09:00:00Z' };
  const LOG = { missionId: 'msn-1', lines: [{ seq: 0, at: '2026-12-13T09:00:01Z', stream: 'system', level: 'info', text: 'session started' }], nextCursor: null, truncated: false };

  it('shows history then live output, sends a follow-up and explains the approval step', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/missions/msn-1': MISSION, '/missions/msn-1/log': LOG,
      '/missions/msn-1/messages': () => jsonResponse({ status: 'APPROVAL_REQUIRED', missionId: 'msn-1', approvalId: 'apr-9', reason: 'Each follow-up needs its own approval.' }),
    });
    renderApp(adapter, '/missions/msn-1');
    expect(await screen.findByText('session started')).toBeInTheDocument();
    const stream = await waitFor(() => { const f = FakeSource.instances.find((x) => x.url.includes('mission=')); expect(f).toBeTruthy(); return f!; });
    expect(stream.url).toBe(`/api/v1/events?mission=msn-1&after=0&project=${TEST_PROJECT}`);
    stream.onmessage?.({ data: JSON.stringify({ id: 'msn-1:40', type: 'mission.output', at: '2026-12-13T09:00:02Z', subject: 'msn-1', data: { seq: 40, stream: 'stdout', text: 'writing src/feature.txt ‮' } }) });
    const line = await screen.findByText(/writing src\/feature\.txt/);
    expect(line.textContent).toContain('\\u{202E}');
    await user.type(screen.getByRole('textbox', { name: /Follow-up message \(/ }), 'Also add a newline');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('link', { name: 'Open approval apr-9' })).toHaveAttribute('href', `/p/${TEST_PROJECT}/approvals?id=apr-9`);
    const sent = posts().find((p) => p.path === '/missions/msn-1/messages')!;
    expect(sent.body).toEqual({ text: 'Also add a newline' }); expect(sent.headers['X-Bootstrap-Intent']).toBe('mission');
    expect(screen.getByText(/A running agent is not interrupted: when it needs a decision from you, it stops and asks/)).toBeInTheDocument();
  });

  it('the agent\'s result block is not shown as raw JSON: the output points to the formatted result of this mission', async () => {
    const block = 'Nothing was changed.\n\nBOOTSTRAP_RESULT_BEGIN\n{"summary": "Market model", "content": "# Market size\\n\\n| Code | Parameter |';
    const log = { ...LOG, lines: [...LOG.lines, { seq: 1, at: '2026-12-13T09:01:00Z', stream: 'stdout', level: 'info', text: block }] };
    const { adapter } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/missions/msn-1': MISSION, '/missions/msn-1/log': log,
      '/tasks/task-1': { task: { id: 'task-1', status: 'COMPLETED', acceptanceCriteria: [] }, comments: [], commentsTotal: 0, acceptanceCriteriaStatus: [], intervention: null, notTracked: [],
        deliverables: [
          { id: 'dlv-old', name: 'Market model', version: 1, status: 'DRAFT', producedBy: 'analyst via claude-code (read-only mission msn-0)', createdAt: '2026-12-13T08:00:00Z' },
          { id: 'dlv-1', name: 'Market model', version: 2, status: 'DRAFT', producedBy: 'analyst via claude-code (read-only mission msn-1)', createdAt: '2026-12-13T09:01:00Z' },
        ] },
      '/deliverables/dlv-1/versions/2/content': { deliverableId: 'dlv-1', version: 2, contentType: 'text/markdown', text: '# Market size in Abidjan\n\nEvery input is an assumption.', truncated: false },
    });
    renderApp(adapter, '/missions/msn-1');
    expect(await screen.findByText('Nothing was changed.')).toBeInTheDocument();
    expect(screen.getByTestId('output-result-pointer')).toHaveTextContent(/shown, formatted, under Result/);
    expect(screen.queryByText(/BOOTSTRAP_RESULT_BEGIN/)).toBeNull();
    const result = await screen.findByTestId('mission-result');
    expect(result).toHaveTextContent('Market model, version 2');
    expect(within(result).getByRole('heading', { name: 'Market size in Abidjan' })).toBeInTheDocument();
  });

  it('cancels a running mission after a confirmation', async () => {
    const user = userEvent.setup();
    let mission: Record<string, unknown> = { ...MISSION, status: 'RUNNING', active: true };
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/missions/msn-1': () => jsonResponse(mission), '/missions/msn-1/log': LOG,
      '/missions/msn-1/cancel': () => { mission = { ...MISSION, status: 'CANCELLED', active: false, resumable: false }; return jsonResponse(mission); },
    });
    renderApp(adapter, '/missions/msn-1');
    await user.click(await screen.findByRole('button', { name: /Cancel mission/ }));
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Stop the mission' }));
    await waitFor(() => expect(posts().some((p) => p.path === '/missions/msn-1/cancel')).toBe(true));
    expect(await screen.findByText('CANCELLED', { exact: false })).toBeInTheDocument();
  });

  it('without a human session the console is read-only', async () => {
    const { adapter } = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/missions/msn-1': MISSION, '/missions/msn-1/log': LOG });
    renderApp(adapter, '/missions/msn-1');
    expect(await screen.findByTestId('mission-unavailable')).toHaveTextContent(/Sign in/);
    expect(screen.getByRole('textbox', { name: /Follow-up message \(/ })).toBeDisabled();
  });
});
