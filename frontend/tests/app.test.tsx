// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { fakeHttp, offlineAdapter, renderApp } from './helpers';

const ROUTES: [string, string][] = [
  ['/', 'Home'], ['/control', 'Control center'], ['/workflows', 'Workflows'], ['/tasks', 'Tasks'], ['/agents', 'Agents'],
  ['/approvals', 'Approvals'], ['/providers', 'Providers'], ['/security', 'Security'], ['/activity', 'Activity'], ['/settings', 'Settings'],
];

describe('routing and shell (demo mode)', () => {
  it.each(ROUTES)('renders %s with its title and the demo banner', async (path, title) => {
    renderApp(new DemoRuntimeAdapter(), path);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByTestId('demo-banner')).toHaveTextContent(/demonstration data/i);
  });

  it('navigates through the sidebar', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    const nav = screen.getByRole('complementary', { name: 'Primary' });
    await user.click(within(nav).getByRole('link', { name: /^Security/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument();
  });

  it('has no Projects page in a project: the sidebar does not list it, and its old address leads home', async () => {
    renderApp(new DemoRuntimeAdapter(), '/projects?id=billing-api');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    const nav = screen.getByRole('complementary', { name: 'Primary' });
    expect(within(nav).queryByRole('link', { name: /^Projects/ })).toBeNull();
  });

  it('shows a not found page for unknown routes', async () => {
    renderApp(new DemoRuntimeAdapter(), '/nope');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });

  it('opens a workflow run with its stages and linked tasks', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sl-0007');
    expect(await screen.findByRole('list', { name: 'Workflow stages' })).toBeInTheDocument();
    expect(document.querySelector('[data-kind="PARALLEL"]')).not.toBeNull();
    // Linked from the stage graph and from the run's task list.
    for (const l of await screen.findAllByRole('link', { name: 'Size the target market' })) expect(l).toHaveAttribute('href', '/tasks?id=task-sl-market');
  });
});

describe('live mode without a backend', () => {
  it('shows no demo banner and no fabricated data', async () => {
    renderApp(offlineAdapter(), '/');
    expect((await screen.findAllByText('Runtime API unavailable')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(screen.queryByText('Billing API')).toBeNull();
    // The merged Home replaces the whole page by an error when nothing could be read: no summary,
    // no figures (the former Overview showed four "Unavailable" figures here).
    expect(screen.queryByTestId('home-summary')).toBeNull();
    expect(screen.queryByLabelText('Decision summary')).toBeNull();
  });

  it('offers a retry on failed calls', async () => {
    renderApp(offlineAdapter(), '/workflows');
    expect(await screen.findByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });

  it('explains an expired session', async () => {
    const { adapter } = fakeHttp({ '/tasks': () => new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }) });
    renderApp(adapter, '/tasks');
    expect(await screen.findByText('Session expired or missing')).toBeInTheDocument();
  });
});

describe('approvals', () => {
  it('disables decisions in demo mode and explains why', async () => {
    renderApp(new DemoRuntimeAdapter(), '/approvals?id=apr-c4d811');
    const panel = await screen.findByTestId('approval-decision');
    expect(within(panel).getByTestId('decision-unavailable')).toHaveTextContent(/Demo mode/);
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(within(panel).getByRole('textbox')).toBeDisabled();
  });

  it('keeps decisions disabled on a live backend without the approval capability', async () => {
    const { adapter } = fakeHttp({
      '/runtime/status': { available: true, version: '2.1.0', capabilities: { approvalDecisions: false } },
      '/session': { authenticated: true, principal: 'operator' },
      '/approvals': [{ id: 'apr-1', status: 'PENDING', action: 'git.push', class: 'EXTERNAL', target: 'origin/main', environment: 'p', scope: 's', requestedBy: 'senior-engineer', requestedAt: '2026-12-12T08:00:00Z' }],
    });
    renderApp(adapter, '/approvals?id=apr-1');
    const panel = await screen.findByTestId('approval-decision');
    await waitFor(() => expect(within(panel).getByTestId('decision-unavailable')).toHaveTextContent(/does not offer/));
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('shows the full context of a pending request', async () => {
    renderApp(new DemoRuntimeAdapter(), '/approvals?id=apr-7f3c21');
    const details = await screen.findByRole('dialog');
    for (const text of ['origin/feature/invoice-export', 'billing-api', 'single push of the current branch', 'senior-engineer', 'audit#1842']) {
      expect(within(details).getAllByText(text, { exact: false }).length).toBeGreaterThan(0);
    }
  });
});

describe('security center', () => {
  it('keeps the overall state UNKNOWN or FAIL when not everything is verified', async () => {
    renderApp(new DemoRuntimeAdapter(), '/security');
    const overall = await screen.findByRole('region', { name: 'Overall security status' });
    expect(overall.dataset.overall).toBe('FAIL');
  });

  it('shows UNKNOWN, not PASS, for unverified capabilities from a live backend', async () => {
    const { adapter } = fakeHttp({ '/security/report': { capabilities: [{ id: 'sandbox', name: 'Sandbox', area: 'Sandbox', status: 'PASS' }, { id: 'egress', name: 'Egress proxy', area: 'Network', status: 'probably fine' }] } });
    renderApp(adapter, '/security');
    const overall = await screen.findByRole('region', { name: 'Overall security status' });
    expect(overall.dataset.overall).toBe('UNKNOWN');
    const row = document.querySelector('[data-capability="egress"]') as HTMLElement;
    expect(within(row).getByText('UNKNOWN')).toBeInTheDocument();
    expect(within(row).queryByText('PASS')).toBeNull();
  });
});

describe('providers', () => {
  it('never renders credentials received from the backend', async () => {
    const { adapter } = fakeHttp({ '/providers': [{ id: 'anthropic', name: 'Anthropic API', kind: 'ai', apiKey: 'sk-ant-api03-LEAKED', availability: 'AVAILABLE', auth: 'AUTHENTICATED' }] });
    renderApp(adapter, '/providers');
    expect(await screen.findByText('Anthropic API')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('LEAKED');
  });

  it('separates model providers from execution providers and shows Codex as unavailable in demo', async () => {
    renderApp(new DemoRuntimeAdapter(), '/providers');
    expect(await screen.findByRole('heading', { name: 'AI model providers' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Agent execution providers' })).toBeInTheDocument();
    const codex = document.querySelector('[data-provider="codex"]') as HTMLElement;
    expect(within(codex).getAllByText('Unavailable').length).toBeGreaterThan(0);
  });

  it('says "Not checked" instead of Unknown before any provider check, and shows the last recorded run', async () => {
    const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    const { adapter } = fakeHttp({ '/providers': [
      { id: 'claude-code', name: 'claude-code', kind: 'agent', availability: 'UNKNOWN', auth: 'UNKNOWN', checkedAt: null, lastSuccessAt: ago(30), lastFailureAt: null, limitations: [] },
      { id: 'codex', name: 'codex', kind: 'agent', availability: 'UNKNOWN', auth: 'UNKNOWN', checkedAt: null, lastSuccessAt: ago(300), lastFailureAt: ago(10), limitations: [] },
      { id: 'ollama', name: 'ollama', kind: 'ai', availability: 'UNKNOWN', auth: 'UNKNOWN', checkedAt: 'not a date', lastSuccessAt: 'nope', limitations: [] },
    ] });
    renderApp(adapter, '/providers');
    await screen.findByText('claude-code', { selector: 'h3' });
    const card = (id: string) => document.querySelector(`[data-provider="${id}"]`) as HTMLElement;
    expect(within(card('claude-code')).getAllByText('Not checked')).toHaveLength(2);
    expect(within(card('claude-code')).getByText('never')).toBeInTheDocument();
    expect(within(card('claude-code')).getByTestId('provider-last-run')).toHaveTextContent('Succeeded 30 min ago');
    const failed = within(card('codex')).getByTestId('provider-last-run');
    expect(failed).toHaveTextContent('Failed 10 min ago, last success 5 h ago');
    expect(failed.className).toContain('text-danger');
    // Malformed dates from the server are dropped, never shown.
    expect(within(card('ollama')).getByTestId('provider-last-run')).toHaveTextContent('none recorded');
    expect(within(card('ollama')).getAllByText('Not checked')).toHaveLength(2);
  });

  it('keeps Unknown wording apart once a check ran: auth not reported, last check shown', async () => {
    const { adapter } = fakeHttp({ '/providers': [
      { id: 'claude-code', name: 'claude-code', kind: 'agent', availability: 'AVAILABLE', auth: 'UNKNOWN', checkedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), lastSuccessAt: null, lastFailureAt: null, limitations: [] },
    ] });
    renderApp(adapter, '/providers');
    const card = await waitFor(() => { const el = document.querySelector('[data-provider="claude-code"]'); if (!el) throw new Error('card not rendered'); return el as HTMLElement; });
    expect(within(card).getByText('Not reported')).toBeInTheDocument();
    expect(within(card).getByText('2 h ago')).toBeInTheDocument();
    expect(within(card).queryByText('Not checked')).toBeNull();
  });
});

describe('settings', () => {
  it('says what the interaction model means instead of showing the raw runtime value alone', async () => {
    renderApp(new DemoRuntimeAdapter(), '/settings');
    const box = await screen.findByTestId('interaction-model');
    await waitFor(() => expect(box).toHaveTextContent('You drive, agents run in the sandbox'));
    expect(box).toHaveTextContent('confined in the KELVYRON sandbox');
    expect(box).toHaveTextContent('CLI_FIRST');
    expect(screen.queryByText('open')).toBeNull();
  });
});

describe('tasks interactions', () => {
  it('filters by status, searches, and opens details', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    await screen.findByRole('region', { name: 'Tasks' });
    await user.click(screen.getByRole('button', { name: /^Failed 1$/ }));
    const rows = () => document.querySelectorAll('[data-ticket-row]');
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('Independent review of policy update')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^All / }));
    await user.type(screen.getByRole('searchbox', { name: 'Search tasks' }), 'runbook');
    expect(rows()).toHaveLength(1);

    await user.click(screen.getByText('Draft incident runbook'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('operations-manager');
  });

  it('sorts a column when its header is clicked', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/agents');
    const table = await screen.findByRole('table', { name: 'Agents' });
    const header = within(table).getAllByRole('columnheader')[0];
    await user.click(within(header).getByRole('button'));
    const names = within(table).getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent ?? '');
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it('agents: says who works now and shows each agent\'s mission and most relevant task', async () => {
    renderApp(new DemoRuntimeAdapter(), '/agents');
    // The demo objective run has two running tasks (business-developer, product-owner).
    expect(await screen.findByTestId('agents-summary')).toHaveTextContent(/3 working now, 4 idle, \d+ inactive\./);
    const row = (await screen.findByText('Senior Engineer')).closest('tr')!;
    expect(row).toHaveTextContent('Implements complex changes inside the sandbox.');
    expect(within(row).getByText('Running:', { exact: false })).toBeInTheDocument();
    expect(row).toHaveTextContent('Implement invoice export endpoint');
    const lead = (await screen.findByText('Tech Lead')).closest('tr')!;
    expect(lead).toHaveTextContent('+1 more');
    expect(screen.getByRole('option', { name: 'Active (3)' })).toBeInTheDocument();
  });

  it('workflows: one line on where each run stands, blockers first, and a status summary', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows');
    // The demo includes one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(await screen.findByTestId('runs-summary')).toHaveTextContent(/2 running, 1 blocked, 1 failed/);
    const table = screen.getByRole('table', { name: 'Workflow runs' });
    expect(within(table).getByRole('columnheader', { name: /Where it stands/ })).toBeInTheDocument();
    expect(within(screen.getByText('Software delivery').closest('tr')!).getByText('Implement, step 4 of 6')).toBeInTheDocument();
    expect(within(screen.getByText('Startup creation and launch').closest('tr')!).getByText(/waits for a human decision/)).toHaveClass('text-warning');
  });

  it('a run page lists the run\'s tasks in process order', async () => {
    renderApp(new DemoRuntimeAdapter(), '/workflows/run-sl-0007');
    const list = await screen.findByRole('list', { name: 'Tasks of Startup creation and launch' });
    const lines = within(list).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(lines[0]).toMatch(/stage 1, Idea/);
    expect(lines[lines.length - 1]).toMatch(/stage 4, Customers and market/);
  });

  it('shows an informative empty state when filters match nothing', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/agents');
    await user.type(await screen.findByRole('searchbox', { name: 'Search agents' }), 'zzzz');
    expect(screen.getByText('No agent matches these filters')).toBeInTheDocument();
  });
});

describe('untrusted content', () => {
  it('renders backend text as text, not HTML', async () => {
    const { adapter } = fakeHttp({ '/activity': [{ id: 'e1', type: 'agent.completed', category: 'agent', message: '<img src=x onerror="window.__pwned=1">done', at: '2026-12-12T08:00:00Z' }] });
    renderApp(adapter, '/activity');
    expect(await screen.findByText(/<img src=x/)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});
