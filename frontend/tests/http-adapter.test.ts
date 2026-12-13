import { describe, expect, it } from 'vitest';
import { ApiAuthError, ApiResponseError, ApiUnavailableError, OperationUnavailableError } from '../src/services/api/errors';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { fakeHttp, jsonResponse, offlineAdapter } from './helpers';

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

  it('does not send an approval decision when the backend does not advertise the capability', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: false } },
      '/session': { authenticated: true, principal: 'operator' },
    });
    await expect(adapter.decideApproval({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'looks right' })).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(fetchImpl.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('does not send an approval decision without an authenticated session', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': { authenticated: false },
    });
    await expect(adapter.decideApproval({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'looks right' })).rejects.toBeInstanceOf(ApiAuthError);
    expect(fetchImpl.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  it('returns the backend state after a decision, not an assumed one', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': { authenticated: true, principal: 'operator' },
      // The backend refuses to mark it approved (for example a second factor is pending).
      '/approvals/apr-1/decision': () => jsonResponse({ id: 'apr-1', status: 'PENDING', class: 'EXTERNAL' }),
    });
    const result = await adapter.decideApproval({ approvalId: 'apr-1', decision: 'APPROVE', reason: 'push is expected' });
    expect(result.status).toBe('PENDING');
    const post = fetchImpl.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({ decision: 'APPROVE', reason: 'push is expected' });
  });

  it('validates the approval id and reason before sending', async () => {
    const { adapter } = fakeHttp({
      '/runtime/status': { available: true, capabilities: { approvalDecisions: true } },
      '/session': { authenticated: true },
    });
    await expect(adapter.decideApproval({ approvalId: '../etc', decision: 'REJECT', reason: 'nope' })).rejects.toThrow(/Invalid approval id/);
    await expect(adapter.decideApproval({ approvalId: 'apr-1', decision: 'REJECT', reason: ' ' })).rejects.toThrow(/reason/);
  });
});
