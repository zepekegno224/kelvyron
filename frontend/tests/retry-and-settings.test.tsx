// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Retry of a failed task where it is reported (Home, an objective), and project settings changed from
// the Settings page with a passkey over the exact change (checked before the prompt). Fake
// authenticator, route table.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { RetryTaskButton } from '../src/components/tasks/RetryTask';
import { ProjectSettingsEditor } from '../src/components/settings/ProjectSettingsEditor';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';
import { bindingDigest } from '../src/services/auth/webauthn';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { ProjectSettingsBinding } from '../src/types/domain';
import { jsonResponse, renderApp } from './helpers';

const CSRF = 'csrf-token-0123456789abcdefghij';
const HUMAN = { authenticated: true, principal: 'owner', kind: 'human', method: 'webauthn', canDecide: true, csrfToken: CSRF };
const STATUS = { available: true, version: '0.1.0', capabilities: { events: true, webAuth: true, taskRuns: true, missions: true, projectSettings: true } };
const SETTINGS = {
  settings: [
    { path: 'mode', section: 'project', label: 'Operating mode', kind: 'choice', options: ['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'], value: 'GENERIC_MODE' },
    { path: 'language', section: 'project', label: 'Language', kind: 'choice', options: ['en', 'fr'], nullable: true, value: null },
    { path: 'resources.taskTimeoutMs', section: 'execution', label: 'Task timeout (minutes)', kind: 'minutes', min: 1, max: 1440, value: 30 },
  ],
  agents: [
    { id: 'tech-lead', name: 'Tech Lead', domain: 'engineering', status: 'AVAILABLE', on: true, busy: false },
    { id: 'qa-engineer', name: 'QA Engineer', domain: 'engineering', status: 'REGISTERED', on: false, busy: false },
    { id: 'senior-engineer', name: 'Senior Engineer', domain: 'engineering', status: 'RUNNING', on: true, busy: true },
  ],
  writable: true, notWritableReason: null, note: 'Saved in the project configuration.',
};
const settingsBinding = (change: ProjectSettingsBinding['change']): ProjectSettingsBinding => ({
  v: 1, kind: 'bootstrap.web.provider-config', rpId: 'localhost', nonce: 'n'.repeat(43), issuedAt: '2026-12-16T10:00:00Z', notAfter: '2026-12-16T10:02:00Z', change,
});

function live(routes: Record<string, unknown>) {
  const passkeys = { create: vi.fn(async () => ({ id: 'n', response: {} })), get: vi.fn(async () => ({ id: 'cred', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' } })) };
  const all: Record<string, unknown> = { '/runtime/status': STATUS, '/session': HUMAN, ...routes };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '').split('?')[0];
    const route = all[path];
    if (route === undefined) return new Response('not found', { status: 404 });
    return typeof route === 'function' ? (route as (i?: RequestInit) => Response | Promise<Response>)(init) : jsonResponse(route);
  });
  const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: fetchImpl as unknown as typeof fetch, passkeys: passkeys as never });
  const posts = () => fetchImpl.mock.calls.filter(([, i]) => i?.method === 'POST')
    .map(([u, i]) => ({ path: String(u).replace('/api/v1', ''), body: JSON.parse(String(i!.body)), headers: i!.headers as Record<string, string> }));
  return { adapter, passkeys, posts };
}
const wrap = (adapter: HttpRuntimeAdapter | DemoRuntimeAdapter, node: React.ReactNode) => render(<MemoryRouter><RuntimeProvider adapter={adapter}>{node}</RuntimeProvider></MemoryRouter>);
const error = (status: number, code: string, message: string) => new Response(JSON.stringify({ error: { code, message } }), { status, headers: { 'content-type': 'application/json' } });

describe('retry a failed task where it is reported', () => {
  it('starts the task again with the same request as the task panel, and shows the outcome', async () => {
    const user = userEvent.setup();
    const { adapter, posts } = live({ '/tasks/task-cr-review/run': { status: 'RUNNING', taskId: 'task-cr-review', missionId: null, executionId: null, executor: 'ai', reason: null } });
    wrap(adapter, <RetryTaskButton taskId="task-cr-review" />);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts().map((p) => p.path)).toEqual(['/tasks/task-cr-review/run']));
    expect(posts()[0].headers['X-Bootstrap-Intent']).toBe('mission');
    expect(await screen.findByRole('status')).toBeInTheDocument();
  });

  it('says why when the task cannot be retried (budget spent)', async () => {
    const user = userEvent.setup();
    const { adapter } = live({ '/tasks/task-cr-review/run': () => error(409, 'NOT_STARTABLE', 'The retry budget is spent (3 of 3 attempts).') });
    wrap(adapter, <RetryTaskButton taskId="task-cr-review" />);
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Cannot retry: .*retry budget is spent/);
  });

  it('on Home, a failed task has its Retry button (disabled in demo mode)', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=needs');
    const list = await screen.findByRole('list', { name: 'Other work waiting for you' });
    const failed = within(list).getAllByRole('listitem').find((li) => li.getAttribute('data-kind') === 'failed')!;
    expect(within(failed).getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(failed).toHaveTextContent('Demo mode: nothing is started.');
  });
});

describe('project settings from the Settings page', () => {
  it('prepares the exact change, checks it before the passkey prompt, then saves it with its own intent', async () => {
    const user = userEvent.setup();
    const change = { type: 'PROJECT_SETTINGS' as const, values: { language: 'fr', 'resources.taskTimeoutMs': 45 }, agents: { 'qa-engineer': true } };
    const b = settingsBinding(change);
    const { adapter, passkeys, posts } = live({
      '/settings': (init?: RequestInit) => (init?.method === 'POST' ? jsonResponse({ ...SETTINGS, settings: SETTINGS.settings.map((s) => (s.path === 'language' ? { ...s, value: 'fr' } : s)) }) : jsonResponse(SETTINGS)),
      '/settings/options': async () => jsonResponse({ stepUpId: b.nonce, binding: b, publicKey: { challenge: await bindingDigest(b), rpId: 'localhost', allowCredentials: [] } }),
    });
    wrap(adapter, <ProjectSettingsEditor />);
    const form = await screen.findByRole('form', { name: 'Project settings' });
    await user.selectOptions(within(form).getByLabelText('Language of AI output and agent missions'), 'fr');
    const timeout = within(form).getByLabelText('Task timeout (minutes)');
    await user.clear(timeout); await user.type(timeout, '45');
    await user.click(within(form).getByLabelText(/QA Engineer/));
    // An agent at work cannot be turned off.
    expect(within(form).getByLabelText(/Senior Engineer/)).toBeDisabled();
    await user.click(within(form).getByRole('button', { name: 'Review 3 changes' }));
    const dialog = await screen.findByTestId('settings-confirm');
    expect(within(dialog).getByTestId('settings-signed-change')).toHaveTextContent('Français');
    expect(within(dialog).getByTestId('settings-signed-change')).toHaveTextContent('45 minutes');
    expect(within(dialog).getByTestId('settings-signed-change')).toHaveTextContent('Agent qa-engineer');
    expect(within(dialog).getByTestId('settings-digest-ok')).toBeInTheDocument();
    expect(passkeys.get).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm with passkey' }));
    expect(await screen.findByRole('status')).toHaveTextContent('The runtime saved the settings.');
    const sent = posts();
    expect(sent.map((p) => p.path)).toEqual(['/settings/options', '/settings']);
    expect(sent.every((p) => p.headers['X-Bootstrap-Intent'] === 'settings')).toBe(true);
    expect(sent[0].body.change).toEqual(change);
    expect(sent[1].body).toMatchObject({ change, stepUpId: b.nonce, assertion: { id: 'cred' } });
  });

  it('refuses to sign a confirmation that differs from the change', async () => {
    const user = userEvent.setup();
    const b = settingsBinding({ type: 'PROJECT_SETTINGS', values: { language: 'en' }, agents: {} });
    const { adapter, passkeys } = live({
      '/settings': SETTINGS,
      '/settings/options': async () => jsonResponse({ stepUpId: b.nonce, binding: b, publicKey: { challenge: await bindingDigest(b), rpId: 'localhost', allowCredentials: [] } }),
    });
    wrap(adapter, <ProjectSettingsEditor />);
    const form = await screen.findByRole('form', { name: 'Project settings' });
    await user.selectOptions(within(form).getByLabelText('Language of AI output and agent missions'), 'fr');
    await user.click(within(form).getByRole('button', { name: 'Review 1 change' }));
    const dialog = await screen.findByTestId('settings-confirm');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('does not match your change');
    expect(within(dialog).getByRole('button', { name: 'Confirm with passkey' })).toBeDisabled();
    expect(passkeys.get).not.toHaveBeenCalled();
  });

  it('in demo mode the page shows the settings and says they cannot be changed; security stays in a terminal', async () => {
    renderApp(new DemoRuntimeAdapter(), '/settings');
    const form = await screen.findByRole('form', { name: 'Project settings' });
    expect(within(form).getByTestId('project-settings-unavailable')).toHaveTextContent('Demo mode: settings cannot be changed.');
    expect(within(form).getByLabelText('Operating mode')).toBeDisabled();
    const elsewhere = screen.getByRole('heading', { level: 2, name: 'Changed elsewhere' }).closest('section')!;
    expect(within(elsewhere).getByText('Security')).toBeInTheDocument();
    expect(within(elsewhere).getAllByText('In a terminal only, by design:')).toHaveLength(3);
    expect(within(elsewhere).getByRole('link', { name: 'Providers page' })).toHaveAttribute('href', '/providers');
  });
});
