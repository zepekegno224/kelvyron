// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { App } from '../src/app/App';
import userEvent from '@testing-library/user-event';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { demoActivity, demoWorkflowRuns } from '../src/services/demo/demo-data';
import { LAST_VISIT_KEY, agentHighlights, changesSince, decisionOrder, nextSteps, runSentence } from '../src/utils/brief';
import { THEME_STORAGE_KEY } from '../src/app/theme';
import type { Approval, WorkflowRun } from '../src/types/domain';
import { offlineAdapter, renderApp } from './helpers';

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });
const run = (id: string) => demoWorkflowRuns.find((r) => r.id === id)!;

describe('brief wording', () => {
  it('describes a running run by its current step', () => {
    expect(runSentence(run('run-sd-0142'))).toBe('Software delivery is at step 4 of 6, "Implement".');
  });
  it('names finished and failed runs plainly', () => {
    const base = demoWorkflowRuns[0];
    expect(runSentence({ ...base, status: 'COMPLETED' } as WorkflowRun)).toBe(`${base.name} is finished.`);
    expect(runSentence({ ...base, status: 'FAILED', currentStage: null } as WorkflowRun)).toBe(`${base.name} stopped with a problem.`);
    expect(runSentence({ ...base, status: 'RUNNING', currentStage: null, progress: 0.5 } as WorkflowRun)).toBe(`${base.name} is 50% done.`);
  });
  it('says what the next steps need, flagging human gates', () => {
    expect(nextSteps(run('run-sd-0142'))).toEqual([
      '"Verify" will be handled by qa-engineer; no human step is planned.',
      '"Review" will be handled by tech-lead; no human step is planned.',
    ]);
    expect(nextSteps({ ...run('run-sd-0142'), status: 'COMPLETED' })).toEqual([]);
  });
  it('keeps only meaningful changes and agent events', () => {
    const changes = changesSince(demoActivity, 0).map((e) => e.type);
    expect(changes).not.toContain('approval.requested');
    expect(changes).not.toContain('runtime.status.changed');
    expect(changes).toContain('approval.resolved');
    expect(agentHighlights(demoActivity).every((e) => e.category === 'agent')).toBe(true);
    expect(changesSince(demoActivity, Date.now() + 1000)).toEqual([]);
  });
});

describe('Home page', () => {
  it('is the home page and the only summary entry in the navigation', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    const nav = screen.getByRole('complementary', { name: 'Primary' });
    expect(within(nav).getByRole('link', { name: /^Home/ })).toHaveAttribute('href', '/');
    expect(within(nav).queryByRole('link', { name: /Overview|Console|Brief/ })).toBeNull();
  });

  it('redirects the old /brief address to the home page', async () => {
    renderApp(new DemoRuntimeAdapter(), '/brief');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
  });

  it('reads as sentences, highest risk first, with section tabs and progress cues', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    // The demo includes one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(await screen.findByTestId('home-summary')).toHaveTextContent(/^3 requests need your decision; 4 workflows are in progress/);
    const items = within(screen.getByRole('list', { name: 'Requests waiting for a decision' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(/fs\.delete.*deletes data and usually cannot be undone \(high risk\)/);
    const tabs = within(screen.getByRole('tablist', { name: 'Home sections' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual(['Needs you now', 'Where projects stand', 'What changed', 'Coming up', 'Agents and resources', 'Runtime, security and providers']);
    expect(screen.getByRole('list', { name: 'Requests waiting for a decision' })).toHaveTextContent(/Safety: one check failed \(Codex nested sandbox\)/);
    await user.click(screen.getByRole('tab', { name: /Where projects stand/ }));
    expect(screen.getByRole('progressbar', { name: 'Software delivery: 3 of 6 steps done' })).toHaveAttribute('aria-valuenow', '3');
    expect(screen.getByText(/^Nothing running in/)).toHaveTextContent('Nothing running in Ops Handbook, Web Shop and Scratch.');
    await user.click(screen.getByRole('tab', { name: 'Coming up' }));
    expect(within(screen.getByRole('list', { name: 'Next steps' })).getByText(/"Verify" will be handled by qa-engineer/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Agents and resources' }));
    expect(await screen.findByText(/cost or budget/)).toBeInTheDocument();
  });

  it('remembers the last visit and reports changes since then', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=changes');
    expect(await screen.findByText(/first visit in this browser/)).toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'Changes since your last visit' })).toBeInTheDocument();
    expect(Number(window.localStorage.getItem(LAST_VISIT_KEY))).toBeGreaterThan(0);
    expect(Object.keys(window.localStorage).every((k) => k === LAST_VISIT_KEY || k === THEME_STORAGE_KEY)).toBe(true);
  });

  it('says plainly when nothing changed since the last visit', async () => {
    window.localStorage.setItem(LAST_VISIT_KEY, String(Date.now() + 60_000));
    renderApp(new DemoRuntimeAdapter(), '/?tab=changes');
    expect(await screen.findByText(/Nothing has changed since then/)).toBeInTheDocument();
  });

  it('offers print and copy actions', async () => {
    const user = userEvent.setup();
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByTestId('home-summary');
    await user.click(screen.getAllByRole('button', { name: 'Print' })[0]);
    expect(print).toHaveBeenCalled();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getAllByRole('button', { name: 'Copy as text' })[0]);
    expect(writeText).toHaveBeenCalled();
    expect(String(writeText.mock.calls[0][0])).not.toMatch(/Copy as text/);
    expect((await screen.findAllByRole('button', { name: 'Copied' })).length).toBeGreaterThan(0);
  });

  it('shows an error, not a reassuring summary, when the runtime is unreachable', async () => {
    renderApp(offlineAdapter(), '/');
    expect(await screen.findByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByTestId('home-summary')).toBeNull();
  });
});

describe('event sentences', () => {
  it('keeps identifiers in their original case', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=changes');
    const list = await screen.findByRole('list', { name: 'Changes since your last visit' });
    expect(list).toHaveTextContent('task-sd-implement moved from blocked to ready');
    expect(list).toHaveTextContent('Software delivery reached stage implement (50%).');
  });
});

describe('Home layout', () => {
  it('replaces anchor links with a real tab bar that scrolls sideways on phones', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const tablist = await screen.findByRole('tablist', { name: 'Home sections' });
    expect(tablist.parentElement).toHaveClass('overflow-x-auto', 'print:hidden');
    expect(tablist).not.toHaveClass('hidden');
    expect(screen.getByTestId('home-band').closest('article')!.querySelector('a[href^="#"]')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Home sections' })).toBeNull();
    const needs = within(tablist).getByRole('tab', { name: /Needs you now/ });
    // 4 approvals and failed checks, plus 2 other items waiting for a person (a failed task, a review).
    expect(needs).toHaveTextContent(/Needs you now\s*6$/);
    expect(tablist).not.toHaveTextContent(/High risk|Failed safety checks/);
  });

  it('shows only the selected panel, wired with aria-selected, aria-controls and a roving tabindex', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByTestId('home-summary');
    const panels = Array.from(screen.getByTestId('home-panels').querySelectorAll(':scope > section[role="tabpanel"]'));
    expect(panels.map((el) => el.id)).toEqual(['home-decisions-panel', 'home-projects-panel', 'home-changes-panel', 'home-next-panel', 'home-agents-panel', 'home-health-panel']);
    expect(panels.filter((el) => !el.hasAttribute('hidden')).map((el) => el.id)).toEqual(['home-decisions-panel']);
    const tabs = screen.getAllByRole('tab');
    for (const t of tabs) {
      const panel = document.getElementById(t.getAttribute('aria-controls')!)!;
      expect(panel).toHaveAttribute('aria-labelledby', t.id);
    }
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1', '-1', '-1']);
    await user.click(screen.getByRole('tab', { name: /^What changed/ }));
    expect(screen.getByRole('tab', { name: /^What changed/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Needs you now/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: /^What changed/ })).toBeVisible();
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'Requests waiting for a decision' })).toBeNull();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['What changed']);
    expect(screen.getByRole('tab', { name: /^What changed/ })).toHaveAttribute('tabindex', '0');
    expect(scroll).not.toHaveBeenCalled();
    } finally { Element.prototype.scrollIntoView = original; }
  });

  it('moves between tabs with Left, Right, Home and End', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    const first = await screen.findByRole('tab', { name: /Needs you now/ });
    first.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Where projects stand/ })).toHaveFocus();
    expect(screen.getByRole('tab', { name: /Where projects stand/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: /^Where projects stand/ })).toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Runtime, security and providers' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Needs you now/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Runtime, security and providers' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: /Needs you now/ })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: /^Needs you now/ })).toBeInTheDocument();
    // Tab leaves the tab list for the panel: only one tab is in the Tab order.
    await user.tab();
    expect(screen.getByRole('tabpanel', { name: /^Needs you now/ })).toHaveFocus();
  });

  it('keeps the active tab in ?tab= and opens it from the URL', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/?tab=agents&keep=1');
    try {
      render(<App adapter={new DemoRuntimeAdapter()} />);
      expect(await screen.findByRole('tab', { name: 'Agents and resources' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText('Work in numbers')).toBeInTheDocument();
      await user.click(screen.getByRole('tab', { name: 'Coming up' }));
      expect(window.location.search).toBe('?tab=next&keep=1');
      expect(screen.getByRole('tabpanel', { name: /^Coming up/ })).toBeInTheDocument();
    } finally { window.history.replaceState(null, '', '/'); }
  });

  it.each(['bogus', 'constructor', '__proto__', 'toString', 'hasOwnProperty', ''])('falls back to the first tab for ?tab=%s', async (value) => {
    renderApp(new DemoRuntimeAdapter(), `/?tab=${encodeURIComponent(value)}`);
    expect(await screen.findByRole('tab', { name: /Needs you now/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(screen.getByRole('tabpanel', { name: /^Needs you now/ })).toBeInTheDocument();
  });

  it('lays the page out as a summary band over full width tab panels', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const band = await screen.findByTestId('home-band');
    expect(within(band).getByTestId('home-summary')).toBeInTheDocument();
    expect(within(band).getByRole('button', { name: 'Copy as text' })).toBeInTheDocument();
    expect(within(band).getByRole('button', { name: 'Print' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Copy as text' })).toHaveLength(1);
    expect(screen.queryByTestId('home-grid')).toBeNull();
    expect(document.querySelector('[class*="max-w-[44rem]"]')).toBeNull();
  });

  it('shortens long change lists and expands them on demand', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/?tab=changes');
    const list = await screen.findByRole('list', { name: 'Changes since your last visit' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(4);
    const more = screen.getByRole('button', { name: 'Show 2 more changes' });
    await user.click(more);
    expect(within(screen.getByRole('list', { name: 'Changes since your last visit' })).getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('Home accessibility and partial data', () => {
  it('gives each decision link a distinct accessible name', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const list = await screen.findByRole('list', { name: 'Requests waiting for a decision' });
    const names = within(list).getAllByRole('link', { name: /^Read the full request and decide/ }).map((l) => l.textContent);
    expect(names.length).toBe(3);
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toMatch(/fs\.delete/);
  });

  it('keeps the readable sections when one part of the runtime fails', async () => {
    const adapter = new DemoRuntimeAdapter();
    vi.spyOn(adapter, 'getSecurityReport').mockRejectedValue(new TypeError('Failed to fetch'));
    renderApp(adapter, '/');
    expect(await screen.findByTestId('home-summary')).toHaveTextContent(/safety checks could not be read\.$/);
    expect(screen.getByText(/Part of the runtime could not be read/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Requests waiting for a decision' })).toBeInTheDocument();
  });

  it('copies the complete brief built from data and announces it', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    await screen.findByTestId('home-summary');
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getAllByRole('button', { name: 'Copy as text' })[0]);
    const text = String(writeText.mock.calls[0][0]);
    expect(text).not.toMatch(/Show \d+ more/);
    for (const title of ['Needs you now', 'Where projects stand', 'What changed', 'Coming up', 'Agents and resources']) expect(text).toContain(title);
    expect(await screen.findByText('Summary copied to the clipboard.')).toBeInTheDocument();
  });

  it('copies every section whatever tab is active', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/?tab=health');
    await screen.findByTestId('home-summary');
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getByRole('button', { name: 'Copy as text' }));
    const text = String(writeText.mock.calls[0][0]);
    for (const title of ['Needs you now', 'Where projects stand', 'What changed', 'Coming up']) expect(text).toContain(title);
    expect(text).toMatch(/fs\.delete/);
  });

  it('keeps every panel in the document for print', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=next');
    await screen.findByTestId('home-summary');
    expect(screen.getByTestId('home-panels').querySelectorAll('section[role="tabpanel"]')).toHaveLength(6);
  });
});

// Former Console page tests, now on Home.
const ap = (id: string, cls: Approval['class'], expiresAt: string | null) => ({ id, class: cls, expiresAt }) as Approval;

describe('decisionOrder', () => {
  it('sorts by risk class, then soonest expiry, with no expiry last', () => {
    const list = [
      ap('sens', 'SENSITIVE', null),
      ap('ext-late', 'EXTERNAL', '2030-01-02T00:00:00Z'),
      ap('del', 'DESTRUCTIVE', null),
      ap('ext-soon', 'EXTERNAL', '2030-01-01T00:00:00Z'),
      ap('ext-none', 'EXTERNAL', null),
    ].sort(decisionOrder);
    expect(list.map((a) => a.id)).toEqual(['del', 'ext-soon', 'ext-late', 'ext-none', 'sens']);
  });
});

describe('Home merges the Brief, Console and Overview', () => {
  it('opens on the decision queue: figures, then pending decisions highest risk first', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const summary = await screen.findByLabelText('Decision summary');
    expect(summary).toHaveTextContent('Decide now3');
    expect(summary).toHaveTextContent('High risk');
    expect(summary).toHaveTextContent('Soonest expiry');
    expect(summary).toHaveTextContent('Blocked work');
    const items = within(screen.getByRole('list', { name: 'Requests waiting for a decision' })).getAllByRole('listitem');
    expect(items[0].querySelector('[data-risk]')).toHaveAttribute('data-risk', 'DESTRUCTIVE');
    expect(within(items[0]).getByRole('link', { name: /^Read the full request and decide/ })).toHaveAttribute('href', expect.stringMatching(/^\/approvals\?id=/));
    // Console details kept: scope and request time.
    expect(items[0]).toHaveTextContent(/Scope: .+\. Requested /);
    // The decision section comes before everything else.
    expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('Needs you now');
  });

  it('lists blocked work and unverified capabilities in "Needs you now"', async () => {
    renderApp(new DemoRuntimeAdapter(), '/');
    const waiting = await screen.findByRole('list', { name: 'Waiting on a person or blocked' });
    expect(within(waiting).getAllByRole('link').length).toBeGreaterThan(0);
    for (const link of within(waiting).getAllByRole('link')) expect(link.getAttribute('href')).toMatch(/^\/(tasks\?id=|control\?facet=process&run=)/);
    expect(screen.getByRole('list', { name: 'Capabilities not verified' })).toHaveTextContent('Codex nested sandbox');
  });

  it('keeps the Overview facts: work figures, runtime, security counts and providers', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/');
    expect(await screen.findAllByRole('link', { name: /^Read the full request and decide/ })).toHaveLength(3);
    await user.click(screen.getByRole('tab', { name: 'Agents and resources' }));
    const work = await screen.findByLabelText('Work in numbers');
    // The list of projects is outside any project ("/" with workspaces); the demo has none, so the figure is not a link.
    expect(within(work).getByText('Projects')).toBeInTheDocument();
    expect(within(work).queryByRole('link', { name: 'Projects' })).toBeNull();
    expect(within(work).getByRole('link', { name: 'Running tasks' })).toHaveAttribute('href', '/tasks?status=RUNNING');
    await user.click(screen.getByRole('tab', { name: 'Runtime, security and providers' }));
    expect(await screen.findByText('Web approvals')).toBeInTheDocument();
    expect(screen.getByLabelText('Security checks by result')).toHaveTextContent('FAIL');
    expect(screen.getByRole('list', { name: 'Providers' }).children.length).toBeGreaterThan(0);
    // Only one Approvals list: the former Overview "Waiting on a decision" card is not repeated.
    expect(document.querySelectorAll('a[href^="/approvals?id="]')).toHaveLength(3);
  });

  it('links workflow runs to the Process facet of the Control center', async () => {
    renderApp(new DemoRuntimeAdapter(), '/?tab=projects');
    const projects = await screen.findByRole('tabpanel', { name: /^Where projects stand/ });
    const runLinks = within(projects).getAllByRole('link').filter((l) => l.getAttribute('href')?.startsWith('/control?facet=process'));
    expect(runLinks.length).toBeGreaterThan(0);
    expect(runLinks.some((l) => l.getAttribute('href') === '/control?facet=process&run=run-sd-0142')).toBe(true);
    expect(projects.querySelector('a[href^="/workflows/"]')).toBeNull();
  });

  it('shows an error state instead of an empty queue when the runtime is unreachable', async () => {
    renderApp(offlineAdapter(), '/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs you right now/)).toBeNull();
    expect((await screen.findAllByRole('button', { name: /retry/i })).length).toBeGreaterThan(0);
  });
});
