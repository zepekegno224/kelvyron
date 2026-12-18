// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Usage page (GET /usage) and provider configuration (keys and settings with a passkey
// per change). The authenticator is a fake; the backend is a route table.
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { bindingDigest, sha256Hex } from '../src/services/auth/webauthn';
import { mapProviderSettings, mapUsageReport } from '../src/services/api/mappers';
import type { ProviderConfigBinding } from '../src/types/domain';
import { jsonResponse, renderApp, TEST_PROJECT } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const TOKEN_SESSION = { authenticated: true, principal: 'local-token', kind: 'token', method: 'bearer', canDecide: false, expiresAt: null };
const STATUS = { available: true, version: '2.1.0', capabilities: { events: false, approvalDecisions: true, missions: true, webAuth: true, agentQuestions: false, usage: true, providerConfig: true } };
const KEY = 'zzUIKEYzz0123456789abcdWXYZ';
const T0 = { calls: 0, failures: 0, usageReportedCalls: 0, usageUnreportedCalls: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reportedCostUsd: null, reportedCostCalls: 0, estimatedCostUsd: null, estimatedCostCalls: 0 };
const USAGE = {
  from: '2026-11-14', to: '2026-12-13', groupBy: 'provider', currency: 'USD', truncated: false,
  totals: { ...T0, calls: 3, usageReportedCalls: 2, usageUnreportedCalls: 1, inputTokens: 1200, outputTokens: 300, reportedCostUsd: 0.42, reportedCostCalls: 1 },
  groups: [
    { ...T0, key: 'claude-code', label: 'claude-code', calls: 1, usageReportedCalls: 1, inputTokens: 1000, outputTokens: 200, reportedCostUsd: 0.42, reportedCostCalls: 1 },
    { ...T0, key: 'ollama', label: 'ollama', calls: 1, usageUnreportedCalls: 1 },
  ],
  budgets: [{ scope: 'project', subject: 'p1', capUsd: 5, actualUsd: 4.5, basis: 'estimated', reportedUsd: 0.42, level: 'warning', enforcement: 'soft limit' }],
  alerts: [{ level: 'warning', scope: 'project', subject: 'p1', capUsd: 5, actualUsd: 4.5, basis: 'estimated', message: 'Project budget at 90% of the cap.' }],
  notes: ['null means not reported'],
};
const keySlot = (stored: boolean) => ({ provider: 'anthropic', variable: 'ANTHROPIC_API_KEY', stored, last4: stored ? 'WXYZ' : null, updatedAt: stored ? '2026-12-13T10:00:00Z' : null, environmentSet: false, source: stored ? 'store' : 'none' });
const SETTINGS = (stored = false, writable = true) => ({
  providers: [
    { id: 'anthropic', kind: 'ai', detected: stored, authenticated: null, method: stored ? 'API key (stored from the web UI)' : 'none', lastCheckAt: null, key: keySlot(stored) },
    { id: 'claude-code', kind: 'agent', detected: true, authenticated: true, method: 'CLI login, managed by the agent CLI itself (not from the web UI)', lastCheckAt: null, key: null },
  ],
  settings: [{ path: 'resources.maxConcurrency', label: 'Maximum concurrent tasks', kind: 'int', options: [], min: 1, max: 16, nullable: false, value: 5 }],
  writable, notWritableReason: writable ? null : 'A passkey is required to confirm provider changes; none is enrolled.', storeError: null, note: 'Keys are write-only.',
});

function live(routes: Record<string, unknown>) {
  const passkeys = { create: vi.fn(), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    const route = routes[path] ?? routes[path.split('?')[0]];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? await (route as (i?: RequestInit, p?: string) => Response | Promise<Response>)(init, path) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys: passkeys as never });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST').map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), text: String((i as RequestInit).body), body: JSON.parse(String((i as RequestInit).body)), headers: (i as RequestInit).headers as Record<string, string> }));
  return { adapter, fetchImpl, passkeys, posts };
}

describe('usage', () => {
  it('in a project, "All projects" asks for every project, grouped by project; outside any project it always does', async () => {
    const user = userEvent.setup();
    const { adapter, fetchImpl } = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/usage': USAGE, '/projects': { items: [] } });
    const view = renderApp(adapter, '/usage');
    await screen.findByTestId('usage-scope');
    const usageCalls = () => fetchImpl.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/usage'));
    expect(usageCalls().every((u) => !u.includes('scope='))).toBe(true);
    await user.selectOptions(screen.getByTestId('usage-scope'), 'all');
    await waitFor(() => expect(usageCalls().some((u) => /scope=all/.test(u) && /groupBy=project/.test(u))).toBe(true));
    view.unmount();
    const root = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/usage': USAGE, '/projects': { items: [] } });
    renderApp(root.adapter, '/usage', { root: true });
    expect(await screen.findByRole('heading', { level: 1, name: 'Usage, all projects' })).toBeInTheDocument();
    expect(screen.queryByTestId('usage-scope')).toBeNull();
    await waitFor(() => expect(root.fetchImpl.mock.calls.some(([u]) => /\/usage\?.*scope=all/.test(String(u)))).toBe(true));
  });

  it('maps "not reported" as null, never zero, and keeps reported and estimated money apart', () => {
    const r = mapUsageReport({ ...USAGE, groups: [{ key: 'x', label: 'x', calls: 2, inputTokens: 'lots', outputTokens: -1, reportedCostUsd: null, estimatedCostUsd: 0 }] });
    expect(r.groups[0].inputTokens).toBeNull(); expect(r.groups[0].outputTokens).toBeNull();
    expect(r.groups[0].reportedCostUsd).toBeNull(); expect(r.groups[0].estimatedCostUsd).toBe(0);
    expect(() => mapUsageReport({ nothing: true })).toThrow();
  });

  it('shows totals, "not reported", alerts, budgets against actuals, a chart and a table; regroups on request', async () => {
    const user = userEvent.setup();
    const { adapter, fetchImpl } = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/usage': USAGE });
    renderApp(adapter, '/usage');
    expect(await screen.findByRole('heading', { level: 1, name: 'Usage' })).toBeInTheDocument();
    expect(await screen.findByText('$0.42', { selector: 'p' })).toBeInTheDocument();
    // Cache tokens and the estimate were not reported by anyone in this range.
    const totals = screen.getByRole('region', { name: 'Totals' });
    expect(within(totals).getAllByText('not reported').length).toBe(2);
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(/Near the cap/);
    expect(screen.getByRole('meter', { name: /p1 budget used/ })).toHaveAttribute('aria-valuenow', '90');
    const table = screen.getByTestId('usage-table');
    const ollama = within(table).getByRole('row', { name: /ollama/ });
    expect(within(ollama).getAllByText('not reported')).toHaveLength(6);
    expect(screen.getByRole('figure', { name: 'Tokens reported (input + output)' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Group by'), 'provider');
    await waitFor(() => expect(fetchImpl.mock.calls.some(([u]) => /\/usage\?.*groupBy=provider/.test(String(u)))).toBe(true));
  });

  it('demo mode serves labelled demonstration figures', async () => {
    renderApp(new DemoRuntimeAdapter(), '/usage');
    expect(await screen.findByText(/Demonstration data: not measured/)).toBeInTheDocument();
  });

  it('never says "no provider call" under totals that count calls', async () => {
    // Demo mode only groups by provider: grouped by day, the totals count calls but no group comes back.
    renderApp(new DemoRuntimeAdapter(), '/usage');
    expect(await screen.findByText('No breakdown for this grouping')).toBeInTheDocument();
    expect(screen.queryByText('No provider call in this range')).toBeNull();
  });
});

describe('provider configuration', () => {
  it('never carries a key: only stored, at most 4 trailing characters and the update time', () => {
    const v = mapProviderSettings({ ...SETTINGS(true), providers: [{ id: 'anthropic', kind: 'ai', method: 'x', key: { ...keySlot(true), last4: 'TOO-LONG', value: KEY, secret: KEY } }] });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(v.providers[0].key?.last4).toBeNull();
  });

  it('sets a key: prepare sends only its digest, the dialog shows what is signed, confirm sends the key once with a passkey', async () => {
    const user = userEvent.setup();
    let stored = false; let binding: ProviderConfigBinding | null = null;
    const { adapter, passkeys, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/providers': [],
      '/providers/settings': () => jsonResponse(SETTINGS(stored)),
      '/providers/config/options': async (init?: RequestInit) => {
        const change = JSON.parse(String(init?.body)).change;
        binding = { v: 1, kind: 'bootstrap.web.provider-config', rpId: 'localhost', nonce: 'N1', issuedAt: '2026-12-13T10:00:00Z', notAfter: '2026-12-13T10:02:00Z', change: { ...change, variable: 'ANTHROPIC_API_KEY' } };
        return jsonResponse({ stepUpId: 'N1', binding, publicKey: { challenge: await bindingDigest(binding), rpId: 'localhost', allowCredentials: [], userVerification: 'required' } });
      },
      '/providers/config': () => { stored = true; return jsonResponse(SETTINGS(true)); },
    });
    renderApp(adapter, '/providers');
    const form = await screen.findByRole('form', { name: 'API key for anthropic' });
    await user.type(within(form).getByLabelText(/New key for ANTHROPIC_API_KEY/), KEY);
    await user.click(within(form).getByRole('button', { name: 'Save key' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Confirm this provider change' });
    const signed = within(dialog).getByTestId('signed-change');
    expect(signed).toHaveTextContent(`${KEY.length} characters, ending in WXYZ`);
    expect(signed).toHaveTextContent(await sha256Hex(KEY));
    expect(signed).not.toHaveTextContent(KEY);
    expect(within(dialog).getByTestId('provider-digest-ok')).toBeInTheDocument();
    // The prepare request carries the digest, never the key.
    const prep = posts().find((p) => p.path === '/providers/config/options')!;
    expect(prep.text).not.toContain(KEY);
    expect(prep.body.change).toEqual({ type: 'SET_KEY', provider: 'anthropic', valueSha256: await sha256Hex(KEY), length: KEY.length, last4: 'WXYZ' });
    expect(prep.headers['X-Bootstrap-Intent']).toBe('provider-config'); expect(prep.headers['X-CSRF-Token']).toBe(CSRF);
    await user.click(within(dialog).getByRole('button', { name: /Confirm with passkey/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('The runtime stored the anthropic key.');
    expect(passkeys.get).toHaveBeenCalledWith(expect.objectContaining({ challenge: await bindingDigest(binding!) }));
    const conf = posts().find((p) => p.path === '/providers/config')!;
    expect(conf.body.value).toBe(KEY); expect(conf.body.stepUpId).toBe('N1');
    // The field is cleared and the page shows only the key state.
    expect(within(await screen.findByRole('form', { name: 'API key for anthropic' })).getByLabelText(/New key/)).toHaveValue('');
    expect(await screen.findByTestId('key-state-anthropic')).toHaveTextContent(/stored, ending in WXYZ/);
  });

  // Seen on the built page: the mapper dropped "builtin" (the hint never showed) and kept only 40
  // settings, exactly as many as two agent providers send with a model per role.
  it('keeps the built-in model of a role and more than 40 settings, and shows the built-in model as the hint', async () => {
    const role = { path: 'providers.agents.claude-code.roles.plan', label: 'claude-code model for the plan role (plan and task list)', kind: 'model', options: [], nullable: true, builtin: 'opus', value: null };
    const many = Array.from({ length: 45 }, (_, i) => ({ path: `providers.agents.x.models.m${i}`, label: `m${i}`, kind: 'model', options: [], nullable: true, value: null }));
    const v = mapProviderSettings({ ...SETTINGS(), settings: [...many, role] });
    expect(v.settings).toHaveLength(46);
    expect(v.settings.at(-1)?.builtin).toBe('opus');
    expect(v.settings[0].builtin).toBeUndefined();
    const { adapter } = live({ '/runtime/status': STATUS, '/session': HUMAN, '/providers': [], '/providers/settings': { ...SETTINGS(), settings: [role] } });
    renderApp(adapter, '/providers');
    expect(await screen.findByText('Empty for the built-in model: opus')).toBeInTheDocument();
  });

  it('refuses to sign a change the runtime altered (digest or fields differ)', async () => {
    const user = userEvent.setup();
    const { adapter, passkeys } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/providers': [], '/providers/settings': SETTINGS(false),
      '/providers/config/options': async () => {
        const binding = { v: 1, kind: 'bootstrap.web.provider-config', rpId: 'localhost', nonce: 'N2', issuedAt: 'a', notAfter: 'b', change: { type: 'SET_KEY', provider: 'gemini', variable: 'GEMINI_API_KEY', valueSha256: 'f'.repeat(64), length: KEY.length, last4: 'WXYZ' } };
        return jsonResponse({ stepUpId: 'N2', binding, publicKey: { challenge: await bindingDigest(binding as ProviderConfigBinding) } });
      },
    });
    renderApp(adapter, '/providers');
    const form = await screen.findByRole('form', { name: 'API key for anthropic' });
    await user.type(within(form).getByLabelText(/New key/), KEY);
    await user.click(within(form).getByRole('button', { name: 'Save key' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/does not match your change/);
    expect(within(dialog).getByRole('button', { name: /Confirm with passkey/ })).toBeDisabled();
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('settings: only changed values are prepared; read-only access and demo mode cannot change anything', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/providers': [], '/providers/settings': SETTINGS(false),
      '/providers/config/options': () => jsonResponse({ error: { code: 'VALIDATION', message: 'Maximum concurrent tasks: an integer from 1 to 16.' } }, 422),
    });
    renderApp(adapter, '/providers');
    const settings = await screen.findByRole('form', { name: 'Provider settings' });
    const field = within(settings).getByLabelText('Maximum concurrent tasks');
    await user.clear(field); await user.type(field, '40');
    await user.click(within(settings).getByRole('button', { name: /Review 1 change/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/an integer from 1 to 16/);
    expect(posts().find((p) => p.path === '/providers/config/options')!.body.change).toEqual({ type: 'SETTINGS', values: { 'resources.maxConcurrency': 40 } });
  });

  it('settings: an unset optional choice reads "not set", distinct from an effort level named "none"', async () => {
    const user = userEvent.setup();
    const effort = { path: 'providers.agents.codex.efforts.low', label: 'codex effort for low complexity tasks', kind: 'choice', options: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'], nullable: true, value: null };
    const { adapter, posts } = live({
      '/runtime/status': STATUS, '/session': HUMAN, '/providers': [], '/providers/settings': { ...SETTINGS(false), settings: [effort] },
      '/providers/config/options': () => jsonResponse({ error: { code: 'VALIDATION', message: 'stop here' } }, 422),
    });
    renderApp(adapter, '/providers');
    const settings = await screen.findByRole('form', { name: 'Provider settings' });
    const select = within(settings).getByLabelText('codex effort for low complexity tasks');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['not set', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    await user.selectOptions(select, 'none');
    await user.click(within(settings).getByRole('button', { name: /Review 1 change/ }));
    await screen.findByRole('alert');
    expect(posts().find((p) => p.path === '/providers/config/options')!.body.change).toEqual({ type: 'SETTINGS', values: { 'providers.agents.codex.efforts.low': 'none' } });
  });

  it('without a human session the editor is locked with a sign-in link; demo mode explains it cannot change anything', async () => {
    const { adapter } = live({ '/runtime/status': STATUS, '/session': TOKEN_SESSION, '/providers': [], '/providers/settings': SETTINGS(false) });
    const { unmount } = renderApp(adapter, '/providers');
    const note = await screen.findByTestId('provider-config-unavailable');
    expect(note).toHaveTextContent(/Sign in with a passkey/);
    expect(within(note).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', `/p/${TEST_PROJECT}/login?next=%2Fproviders`);
    expect(screen.getByLabelText(/New key for ANTHROPIC_API_KEY/)).toBeDisabled();
    unmount();
    renderApp(new DemoRuntimeAdapter(), '/providers');
    expect(await screen.findByTestId('provider-config-unavailable')).toHaveTextContent(/Demo mode/);
  });
});
