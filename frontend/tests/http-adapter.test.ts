// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it, vi } from 'vitest';
import { ApiAuthError, ApiResponseError, ApiUnavailableError, OperationUnavailableError } from '../src/services/api/errors';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { fakeHttp, jsonResponse, offlineAdapter } from './helpers';
import { setLanguageForTests } from '../src/i18n';

describe('HttpRuntimeAdapter', () => {
  it('reports unavailable when no server answers', async () => {
    await expect(offlineAdapter().listProjects()).rejects.toBeInstanceOf(ApiUnavailableError);
  });

  it('reports unavailable for a missing endpoint instead of returning empty data', async () => {
    const { adapter } = fakeHttp({});
    await expect(adapter.listTasks()).rejects.toBeInstanceOf(ApiUnavailableError);
  });

  it('reports unavailable when the address serves HTML (for example the dev server fallback)', async () => {
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } })) as typeof fetch });
    await expect(adapter.getRuntimeStatus()).rejects.toBeInstanceOf(ApiUnavailableError);
  });

  it('maps 401 and 403 to auth errors and 500 to a response error', async () => {
    const mk = (status: number) => new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => jsonResponse({}, status)) as typeof fetch });
    await expect(mk(401).listApprovals()).rejects.toMatchObject({ status: 401 });
    await expect(mk(403).listApprovals()).rejects.toBeInstanceOf(ApiAuthError);
    await expect(mk(500).listApprovals()).rejects.toBeInstanceOf(ApiResponseError);
  });

  it('rejects malformed list payloads', async () => {
    const { adapter } = fakeHttp({ '/projects': { not: 'a list' } });
    await expect(adapter.listProjects()).rejects.toBeInstanceOf(ApiResponseError);
  });

  it('sends same-origin credentials and never an Authorization header', async () => {
    const { adapter, fetchImpl } = fakeHttp({ '/projects': [] });
    await adapter.listProjects();
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe('same-origin');
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });

  // Decisions are two steps (prepare the binding, confirm with a passkey). Converted from
  // the single decideApproval({ decision, reason }) POST of the read-only era.
  const CSRF = 'csrf-token-0123456789abcdefghij';
  const human = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
  const posts = (f: ReturnType<typeof fakeHttp>['fetchImpl']) => f.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

  it('does not send an approval decision when the backend does not advertise the capability', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: false } },
      '/session': human,
    });
    await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'looks right' })).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(posts(fetchImpl)).toHaveLength(0);
  });

  it('does not send an approval decision without a signed-in human session (the token is read-only)', async () => {
    for (const session of [{ authenticated: false }, { authenticated: true, principal: 'local-token', kind: 'token' }]) {
      const { adapter, fetchImpl } = fakeHttp({
        '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
        '/session': session,
      });
      await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'looks right' })).rejects.toBeInstanceOf(ApiAuthError);
      expect(posts(fetchImpl)).toHaveLength(0);
    }
  });

  it('returns the backend state after a decision, not an assumed one; signs only the verified binding', async () => {
    const { bindingDigest } = await import('../src/services/auth/webauthn');
    const binding = { v: 1, kind: 'kelvyron.web.decision', rpId: 'localhost', nonce: 'n1', issuedAt: '2026-12-13T10:00:00.000Z', notAfter: '2026-12-13T10:02:00.000Z', decision: 'APPROVE',
      approval: { id: 'apr-1', action: 'git.push', target: 'origin/main', environment: 'local', scope: 'origin/main', class: 'EXTERNAL', context: null }, grant: { expiresInMinutes: 30, maxUses: 2 }, reason: 'push is expected' } as const;
    const challenge = await bindingDigest(binding as never);
    const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
    const routes: Record<string, unknown> = {
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': human,
      '/approvals/apr-1/decision/options': () => jsonResponse({ stepUpId: 'n1', binding, publicKey: { challenge, rpId: 'localhost', allowCredentials: [], userVerification: 'required' } }),
      // The backend refuses to mark it approved (for example the daemon is unreachable): PENDING stays.
      '/approvals/apr-1/decision': () => jsonResponse({ id: 'apr-1', status: 'PENDING', class: 'EXTERNAL' }),
    };
    const { fetchImpl } = fakeHttp(routes);
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
    const prepared = await adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'push is expected', expiresInMinutes: 30, maxUses: 2 });
    expect(prepared.digestVerified).toBe(true);
    const result = await adapter.confirmDecision(prepared);
    expect(result.status).toBe('PENDING');
    expect(passkeys.get).toHaveBeenCalledWith(expect.objectContaining({ challenge }));
    const [opts, decide] = posts(fetchImpl);
    expect(JSON.parse(String((opts[1] as RequestInit).body))).toEqual({ decision: 'APPROVE', reason: 'push is expected', expiresInMinutes: 30, maxUses: 2 });
    const body = JSON.parse(String((decide[1] as RequestInit).body));
    expect(body).toMatchObject({ decision: 'APPROVE', reason: 'push is expected', expiresInMinutes: 30, maxUses: 2, stepUpId: 'n1', assertion: { id: 'cred' } });
    const headers = (decide[1] as RequestInit).headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe(CSRF); expect(headers['X-Kelvyron-Intent']).toBe('approval-decision');
    expect(JSON.stringify(headers)).not.toMatch(/authorization/i);
  });

  it('never asks the authenticator when the prepared binding differs from the decision', async () => {
    const passkeys = { create: vi.fn(), get: vi.fn() };
    const binding = { v: 1, kind: 'kelvyron.web.decision', rpId: 'localhost', nonce: 'n1', issuedAt: 'a', notAfter: 'b', decision: 'APPROVE',
      approval: { id: 'apr-1', action: 'git.push', target: 'origin/main', environment: 'local', scope: 'origin/main', class: 'EXTERNAL', context: null }, grant: { expiresInMinutes: 1440, maxUses: 10 }, reason: 'push is expected' };
    const { fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': human,
      '/approvals/apr-1/decision/options': () => jsonResponse({ stepUpId: 'n1', binding, publicKey: { challenge: 'x', rpId: 'localhost' } }),
    });
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
    const prepared = await adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'push is expected', expiresInMinutes: 30, maxUses: 1 });
    expect(prepared.digestVerified).toBe(false);
    await expect(adapter.confirmDecision(prepared)).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  // Inside the decision window the runtime prepares a binding without a passkey challenge.
  it('a windowed decision is sent without asking the authenticator, only when the binding matches', async () => {
    const binding = { v: 1, kind: 'kelvyron.web.decision', rpId: 'localhost', nonce: 'n2', issuedAt: 'a', notAfter: 'b', decision: 'APPROVE',
      approval: { id: 'apr-2', action: 'agent.execute', target: 'task:task-1', environment: 'local', scope: 'task:task-1', class: 'SENSITIVE', context: null }, grant: { expiresInMinutes: 60, maxUses: 1 }, reason: 'go ahead please' };
    const passkeys = { create: vi.fn(), get: vi.fn() };
    const { fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': human,
      '/approvals/apr-2/decision/options': () => jsonResponse({ stepUpId: 'n2', binding, windowed: true }),
      '/approvals/apr-2/decision': () => jsonResponse({ id: 'apr-2', status: 'APPROVED', class: 'SENSITIVE' }),
    });
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
    const prepared = await adapter.prepareDecision({ approvalId: 'apr-2', decision: 'APPROVE', reason: 'go ahead please', expiresInMinutes: 60, maxUses: 1 });
    expect([prepared.windowed, prepared.digestVerified]).toEqual([true, true]);
    expect((await adapter.confirmDecision(prepared)).status).toBe('APPROVED');
    expect(passkeys.get).not.toHaveBeenCalled();
    const body = JSON.parse(String((posts(fetchImpl)[1][1] as RequestInit).body));
    expect(body).toEqual({ decision: 'APPROVE', reason: 'go ahead please', expiresInMinutes: 60, maxUses: 1, stepUpId: 'n2' });
    // A windowed binding for another decision is refused before anything is sent.
    const other = await adapter.prepareDecision({ approvalId: 'apr-2', decision: 'APPROVE', reason: 'go ahead please', expiresInMinutes: 30, maxUses: 1 });
    expect(other.digestVerified).toBe(false);
    await expect(adapter.confirmDecision(other)).rejects.toBeInstanceOf(OperationUnavailableError);
  });

  it('batch approval: the page checks the signed list and the digest before the one passkey prompt', async () => {
    const { bindingDigest } = await import('../src/services/auth/webauthn');
    const ap = (id: string) => ({ id, action: 'agent.execute', target: `task:${id}`, environment: 'local', scope: `task:${id}`, class: 'SENSITIVE', context: null });
    const binding = { v: 1, kind: 'kelvyron.web.batch-decision', rpId: 'localhost', nonce: 'n3', issuedAt: 'a', notAfter: 'b', decision: 'APPROVE', approvals: [ap('apr-a'), ap('apr-b')], grant: { expiresInMinutes: 60, maxUses: 1 }, reason: 'all fine here' } as const;
    const challenge = await bindingDigest(binding as never);
    const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
    const { fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': human,
      '/approvals/batch/options': () => jsonResponse({ stepUpId: 'n3', binding, windowed: false, publicKey: { challenge, rpId: 'localhost' } }),
      '/approvals/batch/decide': () => jsonResponse({ decided: [{ id: 'apr-a', status: 'APPROVED' }, { id: 'apr-b', status: 'APPROVED' }], workflowsResumed: ['run-1', 'bad id'] }),
    });
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
    const p = await adapter.prepareBatchDecision({ approvalIds: ['apr-a', 'apr-b'], reason: 'all fine here', expiresInMinutes: 60, maxUses: 1 });
    expect([p.windowed, p.digestVerified]).toEqual([false, true]);
    const r = await adapter.confirmBatchDecision(p);
    expect(r.decided.map((a) => a.status)).toEqual(['APPROVED', 'APPROVED']);
    expect(r.workflowsResumed).toEqual(['run-1']);
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((posts(fetchImpl)[1][1] as RequestInit).body))).toMatchObject({ ids: ['apr-a', 'apr-b'], stepUpId: 'n3', assertion: { id: 'cred' } });
    // A list that differs from the selection is never signed.
    const fewer = await adapter.prepareBatchDecision({ approvalIds: ['apr-a'], reason: 'all fine here', expiresInMinutes: 60, maxUses: 1 });
    expect(fewer.digestVerified).toBe(false);
    await expect(adapter.confirmBatchDecision(fewer)).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    await expect(adapter.prepareBatchDecision({ approvalIds: Array.from({ length: 21 }, (_, i) => `apr-${i}`), reason: 'all fine here' })).rejects.toThrow(/1 to 20/);
  });

  it('validates the approval id, reason, lifetime and uses before sending', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': human,
    });
    await expect(adapter.prepareDecision({ approvalId: '../etc', decision: 'REJECT', reason: 'nope' })).rejects.toThrow(/Invalid approval id/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'REJECT', reason: ' ' })).rejects.toThrow(/reason/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'REJECT', reason: 'bidi \u202e text' })).rejects.toThrow(/invisible/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'fine', expiresInMinutes: 5000 })).rejects.toThrow(/lifetime/);
    await expect(adapter.prepareDecision({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'fine', maxUses: 50 })).rejects.toThrow(/uses/);
    expect(posts(fetchImpl)).toHaveLength(0);
  });

  it('shows the runtime refusal message and code on write errors', async () => {
    const { adapter } = fakeHttp({
      '/session': human,
      '/missions/msn-1/cancel': () => jsonResponse({ error: { code: 'CSRF_REFUSED', message: 'The CSRF token is missing or does not match this session.' } }, 403),
      '/tasks/task-1/run': () => jsonResponse({ error: { code: 'TOO_MANY_RUNS', message: 'At most 2 missions.' } }, 429),
    });
    await expect(adapter.cancelMission('msn-1')).rejects.toMatchObject({ status: 403, code: 'CSRF_REFUSED', message: expect.stringMatching(/CSRF/) });
    await expect(adapter.startTaskMission('task-1')).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_RUNS' });
    await expect(adapter.sendMissionMessage('msn-1', '')).rejects.toBeInstanceOf(OperationUnavailableError);
    await expect(adapter.sendMissionMessage('../x', 'hello')).rejects.toThrow(/Invalid mission id/);
  });

  it('shows a known runtime error message in the interface language; an unknown one as written', async () => {
    const { adapter } = fakeHttp({
      '/session': human,
      '/missions/msn-1/cancel': () => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Unknown endpoint.' } }, 409),
      '/tasks/task-1/run': () => jsonResponse({ error: { code: 'CONFLICT', message: 'Something only this provider says.' } }, 409),
    });
    setLanguageForTests('fr');
    try {
      await expect(adapter.cancelMission('msn-1')).rejects.toMatchObject({ status: 409, message: expect.not.stringMatching(/Unknown endpoint/) });
      await expect(adapter.startTaskMission('task-1')).rejects.toMatchObject({ message: 'Something only this provider says.' });
    } finally { setLanguageForTests('en'); }
    await expect(adapter.cancelMission('msn-1')).rejects.toMatchObject({ message: 'Unknown endpoint.' });
  });

  it('passkey sign-in posts the assertion and keeps the new CSRF token in memory only', async () => {
    const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: {} })) };
    const { fetchImpl } = fakeHttp({
      '/auth/login/options': () => jsonResponse({ loginId: 'L1', publicKey: { challenge: 'L1', rpId: 'localhost' } }),
      '/auth/login': () => jsonResponse({ session: { ...human, csrfToken: 'new-csrf-token-0123456789abc' } }),
      '/missions/msn-1/cancel': () => jsonResponse({ id: 'msn-1', status: 'CANCELLED' }),
    });
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys });
    const s = await adapter.signInWithPasskey();
    expect(s.kind).toBe('human'); expect(s.canDecide).toBe(true);
    expect(JSON.parse(String((posts(fetchImpl)[1][1] as RequestInit).body))).toEqual({ loginId: 'L1', credential: { id: 'cred', response: {} } });
    expect((await adapter.cancelMission('msn-1')).status).toBe('CANCELLED');
    expect(((posts(fetchImpl)[2][1] as RequestInit).headers as Record<string, string>)['X-CSRF-Token']).toBe('new-csrf-token-0123456789abc');
    expect(JSON.stringify(localStorage)).not.toMatch(/csrf/);
  });
});
