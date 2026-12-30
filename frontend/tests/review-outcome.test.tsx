// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Seen live: a review asked for changes, the agents accepted the work anyway, and the pages showed
// "all criteria met" and "Delivered and accepted" with no sign of it.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { demoApprovals, demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import { mapTaskDetail } from '../src/services/api/mappers';
import type { Approval, ReviewOutcome, Task, WorkflowRun } from '../src/types/domain';
import { renderApp } from './helpers';

const changes: ReviewOutcome = {
  verdict: 'REQUEST_CHANGES', total: 4,
  findings: [
    { severity: 'medium', file: 'carnet.js:241', issue: 'An export inside the notes folder is read as a note', recommendation: 'Refuse that destination' },
    { severity: 'low', file: null, issue: 'Second finding', recommendation: null },
    { severity: 'odd', file: null, issue: 'Third finding', recommendation: null },
    { severity: null, file: null, issue: 'Fourth finding', recommendation: null },
  ],
};

/** The demo objective, delivered, with one of its work tasks a review that concluded `review`. */
function delivered(reviewId: string, review: ReviewOutcome) {
  const od = demoWorkflowRuns.find((r) => r.id === 'run-od-0003')!;
  const run: WorkflowRun = { ...od, status: 'COMPLETED', stages: od.stages.map((s) => ({ ...s, status: 'COMPLETED' })) };
  const tasks: Task[] = demoTasks.filter((t) => t.workflowRunId === od.id).map((t) => ({ ...t, status: 'COMPLETED', type: t.id === reviewId ? 'code-review' : t.type }));
  const adapter = new DemoRuntimeAdapter();
  const base = { runs: adapter.listWorkflowRuns, tasks: adapter.listTasks, task: adapter.getTask };
  adapter.listWorkflowRuns = async () => (await base.runs()).map((r) => (r.id === run.id ? run : r));
  adapter.listTasks = async () => {
    const all = await base.tasks();
    return all.map((t) => (tasks.find((x) => x.id === t.id) as typeof t | undefined) ?? t);
  };
  adapter.getTask = async (id: string) => ({ ...(await base.task(id)), review: id === reviewId ? review : null });
  return adapter;
}

describe('the verdict of a review is shown to the person', () => {
  it('a delivered objective says a review asked for changes, what it found and what ran after it', async () => {
    renderApp(delivered('task-od-w-segments', changes), '/objectives/run-od-0003');
    const notice = await screen.findByTestId('review-notice');
    expect(notice).toHaveTextContent('A review asked for changes: Describe three customer segments');
    expect(notice).toHaveTextContent('Tasks that ran after this review: Write the go or no-go recommendation');
    expect(notice).toHaveTextContent('An export inside the notes folder is read as a note');
    expect(notice).toHaveTextContent('Recommendation: Refuse that destination');
    expect(notice).not.toHaveTextContent('Fourth finding');
    expect(notice).toHaveTextContent('1 more not shown here.');
  });

  it('says it before the person accepts the work, too', async () => {
    const adapter = delivered('task-od-w-segments', changes);
    const base = { runs: adapter.listWorkflowRuns, tasks: adapter.listTasks, approvals: adapter.listApprovals };
    const gate = (key: string) => key === 'delivery-acceptance';
    adapter.listWorkflowRuns = async () => (await base.runs()).map((r) => (r.id === 'run-od-0003' ? { ...r, status: 'BLOCKED', stages: r.stages.map((s) => (gate(s.key) ? { ...s, status: 'BLOCKED' } : s)) } : r));
    adapter.listTasks = async () => (await base.tasks()).map((t) => (t.id === 'task-od-acceptance' ? { ...t, status: 'BLOCKED' } : t));
    const pending: Approval = { ...demoApprovals.find((a) => a.id === 'apr-od-plan')!, id: 'apr-od-accept', status: 'PENDING', target: 'gate:run-od-0003:delivery-acceptance', taskId: 'task-od-acceptance', decidedBy: null };
    adapter.listApprovals = async () => [pending, ...(await base.approvals())];
    renderApp(adapter, '/objectives/run-od-0003');
    const notice = await screen.findByTestId('review-notice');
    expect(screen.getByTestId('objective-now')).toHaveAttribute('data-kind', 'decide');
    expect(notice).toHaveTextContent('A review asked for changes');
  });

  it('says when nothing ran after the review', async () => {
    renderApp(delivered('task-od-w-reco', changes), '/objectives/run-od-0003');
    expect(await screen.findByTestId('review-notice')).toHaveTextContent('No task ran after this review to act on it.');
  });

  it('says nothing about a review that approves', async () => {
    renderApp(delivered('task-od-w-segments', { verdict: 'APPROVE', findings: [], total: 0 }), '/objectives/run-od-0003');
    const now = await screen.findByTestId('objective-now');
    expect(now).toHaveAttribute('data-kind', 'done');
    await new Promise((r) => setTimeout(r, 50));
    expect(within(now).queryByTestId('review-notice')).toBeNull();
  });

  it('says when KELVYRON ran no test or command on the code, and nothing otherwise', async () => {
    for (const [ran, expected] of [[false, true], [true, false], [null, false]] as const) {
      const adapter = delivered('task-od-w-segments', { verdict: 'APPROVE', findings: [], total: 0 });
      const base = adapter.listWorkflowRuns;
      adapter.listWorkflowRuns = async () => (await base()).map((r) => ({ ...r, commandsRunByKelvyron: ran }));
      const view = renderApp(adapter, '/objectives/run-od-0003');
      const now = await screen.findByTestId('objective-now');
      expect(within(now).queryByTestId('nothing-run-notice') !== null).toBe(expected);
      if (expected) expect(now).toHaveTextContent('KELVYRON ran no test and no command on this work');
      view.unmount();
    }
  });

  it('a delivery nobody accepted says so and shows its review', async () => {
    const adapter = new DemoRuntimeAdapter();
    const base = { runs: adapter.listWorkflowRuns, tasks: adapter.listTasks };
    adapter.listWorkflowRuns = async () => (await base.runs()).map((r) => (r.id === 'run-sd-0142' ? { ...r, status: 'COMPLETED', stages: r.stages.map((s) => ({ ...s, status: 'COMPLETED' })) } : r));
    adapter.listTasks = async () => (await base.tasks()).map((t) => (t.workflowRunId === 'run-sd-0142' ? { ...t, status: 'COMPLETED' } : t));
    adapter.listApprovals = async () => [];
    renderApp(adapter, '/objectives/run-sd-0142');
    const now = await screen.findByTestId('objective-now');
    expect(now).toHaveAttribute('data-kind', 'done');
    expect(now).toHaveTextContent('Nobody has accepted this result');
    expect(now).not.toHaveTextContent('Delivered and accepted');
    expect(within(now).getByTestId('unaccepted-review')).toHaveTextContent('Read before using it: Review invoice export changes');
  });

  it('an accepted delivery asks for nothing more to read', async () => {
    renderApp(delivered('task-od-w-segments', { verdict: 'APPROVE', findings: [], total: 0 }), '/objectives/run-od-0003');
    const now = await screen.findByTestId('objective-now');
    expect(now).toHaveTextContent('Delivered and accepted');
    expect(within(now).queryByTestId('unaccepted-review')).toBeNull();
  });

  it('the task drawer shows the verdict and every finding', async () => {
    class Reviewed extends DemoRuntimeAdapter {
      getTask = async (id: string) => ({ ...(await new DemoRuntimeAdapter().getTask(id)), review: changes });
    }
    renderApp(new Reviewed(), '/tasks?id=task-sd-plan');
    const dialog = await screen.findByRole('dialog', { name: 'Plan invoice export implementation' });
    expect(await within(dialog).findByTestId('review-verdict')).toHaveTextContent('The review asks for changes');
    const findings = within(dialog).getByRole('list', { name: 'Review findings' });
    expect(within(findings).getAllByRole('listitem')).toHaveLength(4);
    expect(findings).toHaveTextContent('carnet.js:241');
    expect(findings).toHaveTextContent('odd');
  });

  it('maps only a known verdict and written findings', () => {
    const detail = (review: unknown) => mapTaskDetail({ task: { id: 'task-1' }, review }).review;
    expect(detail(undefined)).toBeNull();
    expect(detail({ verdict: 'MAYBE', findings: [] })).toBeNull();
    expect(detail({ verdict: 'APPROVE' })).toEqual({ verdict: 'APPROVE', findings: [], total: 0 });
    expect(detail({ verdict: null, total: 1, findings: [{ issue: 'x' }] })).toEqual({ verdict: null, total: 1, findings: [{ severity: null, file: null, issue: 'x', recommendation: null }] });
  });
});
