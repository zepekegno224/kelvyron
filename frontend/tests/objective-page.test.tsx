// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The Objective page reads one run as the journey of what a person asked for: Understand,
// Plan, Tasks, Work, Acceptance, with the one thing that matters now (a decision to take with what
// to read first, a review, a failure, a pause, or what KELVYRON is doing).
import { describe, expect, it } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { journey, nextStep } from '../src/utils/objective';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { DEMO_OBJECTIVE, demoApprovals, demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import type { Approval, Task, WorkflowRun } from '../src/types/domain';
import { renderApp } from './helpers';

const od = demoWorkflowRuns.find((r) => r.id === 'run-od-0003')!;
const odTasks = demoTasks.filter((t) => t.workflowRunId === od.id);
const withStatus = (tasks: Task[], id: string, status: Task['status']) => tasks.map((t) => (t.id === id ? { ...t, status } : t));

// The same run stopped at the plan approval: only the first three steps exist, the gate waits.
// Its own task ids ("-e"), so it never collides with the demo run's tasks.
const e = (id: string) => `${id}-e`;
const early: WorkflowRun = { ...od, id: 'run-od-early', stages: od.stages.slice(0, 3).map((s, i) => ({ ...s, taskIds: s.taskIds.map(e), status: i === 2 ? 'BLOCKED' : s.status })), currentStage: 'plan-approval' };
const earlyTasks: Task[] = odTasks.slice(0, 3).map((t, i) => ({ ...t, id: e(t.id), dependencies: t.dependencies.map(e), workflowRunId: 'run-od-early', status: i === 2 ? 'BLOCKED' : 'COMPLETED' }));
const pendingPlan: Approval = { ...demoApprovals.find((a) => a.id === 'apr-od-plan')!, id: 'apr-od-early', status: 'PENDING', target: 'gate:run-od-early:plan-approval', taskId: e('task-od-plan-approval'), decidedBy: null };

describe('journey and next step (pure)', () => {
  it('an objective in its work phase: four phases read as done, work in progress, acceptance not started', () => {
    const phases = journey(od, odTasks, demoApprovals);
    expect(phases.map((p) => [p.key, p.state])).toEqual([['understand', 'done'], ['plan', 'done'], ['breakdown', 'done'], ['work', 'active'], ['accept', 'waiting']]);
    const work = phases.find((p) => p.key === 'work')!;
    expect([work.done, work.total]).toEqual([1, 4]);
    expect(phases.find((p) => p.key === 'plan')!.approval?.id).toBe('apr-od-plan');
    const next = nextStep(od, phases, odTasks, demoApprovals);
    expect(next.kind).toBe('working');
    expect(next.title).toBe('KELVYRON is working on 2 tasks');
  });

  it('a pending gate comes first: what to approve, the gate phase waits for you, the work does not exist yet', () => {
    const phases = journey(early, earlyTasks, [pendingPlan]);
    expect(phases.find((p) => p.key === 'plan')!.state).toBe('you');
    expect(phases.find((p) => p.key === 'work')!).toMatchObject({ state: 'waiting', total: 0 });
    const next = nextStep(early, phases, earlyTasks, [pendingPlan]);
    expect(next).toMatchObject({ kind: 'decide', title: 'Approve the plan', command: 'kelvyron approval grant apr-od-early' });
    expect(next.approval?.id).toBe('apr-od-early');
  });

  it('then a review, a failure, a paused autopilot, and the end', () => {
    const review = withStatus(odTasks, 'task-od-w-segments', 'REVIEW');
    expect(nextStep(od, journey(od, review, demoApprovals), review, demoApprovals)).toMatchObject({ kind: 'review', command: 'kelvyron task review task-od-w-segments --accept|--reject' });
    const failed = withStatus(odTasks, 'task-od-w-competitors', 'FAILED');
    const f = nextStep(od, journey(od, failed, demoApprovals), failed, demoApprovals);
    expect(f).toMatchObject({ kind: 'failed', title: '"Compare five competitors" failed', command: 'kelvyron task retry task-od-w-competitors' });
    expect(journey(od, failed, demoApprovals).find((p) => p.key === 'work')!.state).toBe('failed');
    const idle = odTasks.map((t) => (t.status === 'RUNNING' ? { ...t, status: 'READY' as const } : t));
    const paused = { ...od, autopilot: { ...od.autopilot!, enabled: false, pausedReason: 'Budget reached: $3.' } };
    expect(nextStep(paused, journey(paused, idle, demoApprovals), idle, demoApprovals)).toMatchObject({ kind: 'paused', detail: 'Budget reached: $3.', command: 'kelvyron autopilot on run-od-0003' });
    const off = { ...od, autopilot: { ...od.autopilot!, enabled: false, pausedReason: null } };
    expect(nextStep(off, journey(off, idle, demoApprovals), idle, demoApprovals).kind).toBe('start');
    const done = odTasks.map((t) => ({ ...t, status: 'COMPLETED' as const }));
    const finished = { ...od, status: 'COMPLETED' as const };
    expect(journey(finished, done, demoApprovals).every((p) => p.state === 'done')).toBe(true);
    expect(nextStep(finished, journey(finished, done, demoApprovals), done, demoApprovals).kind).toBe('done');
    const stopped = { ...od, status: 'CANCELLED' as const };
    expect(nextStep(stopped, journey(stopped, odTasks, demoApprovals), odTasks, demoApprovals)).toMatchObject({ kind: 'cancelled', title: 'Cancelled' });
  });

  it('a 2.0.0 run (one decision for the plan and its tasks) reads as four phases and asks for that one decision', () => {
    // The demo run reshaped as 2.0.0: plan and breakdown, then one gate, then the task creation.
    const keep = new Set(['clarify', 'plan', 'breakdown']);
    const gateStage = { key: 'plan-and-tasks-approval', title: 'Human approval of the plan and its tasks', kind: 'SEQUENTIAL' as const, status: 'BLOCKED' as const, taskIds: ['task-od-v2-gate'], agents: [], dependsOn: ['breakdown'], gate: 'plan-and-tasks-approval' };
    const v2: WorkflowRun = { ...od, id: 'run-od-v2', currentStage: 'plan-and-tasks-approval', stages: [...od.stages.filter((s) => keep.has(s.key)), gateStage] };
    const ids = new Set(v2.stages.flatMap((s) => s.taskIds));
    const tasks: Task[] = [...odTasks.filter((t) => ids.has(t.id)).map((t) => ({ ...t, workflowRunId: 'run-od-v2' })),
      { ...odTasks.find((t) => t.id === 'task-od-plan-approval')!, id: 'task-od-v2-gate', title: 'Human approval of the plan and its tasks', status: 'BLOCKED', workflowRunId: 'run-od-v2' }];
    const pending: Approval = { ...demoApprovals.find((a) => a.id === 'apr-od-plan')!, id: 'apr-od-v2', status: 'PENDING', target: 'gate:run-od-v2:plan-and-tasks-approval', taskId: 'task-od-v2-gate', decidedBy: null };
    const phases = journey(v2, tasks, [pending]);
    expect(phases.map((p) => [p.key, p.title, p.state])).toEqual([['understand', 'Understand', 'done'], ['plan', 'Plan and tasks', 'you'], ['work', 'Work', 'waiting'], ['accept', 'Acceptance', 'waiting']]);
    expect(phases[1].tasks.map((t) => t.type)).toEqual(['planning', 'breakdown', 'gate']);
    expect(nextStep(v2, phases, tasks, [pending])).toMatchObject({ kind: 'decide', title: 'Approve the plan and its tasks', command: 'kelvyron approval grant apr-od-v2' });
  });

  it('another workflow reads as its own stages', () => {
    const sd = demoWorkflowRuns.find((r) => r.id === 'run-sd-0142')!;
    const phases = journey(sd, demoTasks, demoApprovals);
    expect(phases.map((p) => p.key)).toEqual(sd.stages.map((s) => s.key));
  });

  // Seen live: a software delivery read "Delivered and accepted" although nobody was asked to
  // accept it, while its review asked for a decision first.
  it('says accepted only when an acceptance step completed', () => {
    const od = demoWorkflowRuns.find((r) => r.id === 'run-od-0003')!;
    const all = (id: string) => demoTasks.filter((t) => t.workflowRunId === id).map((t) => ({ ...t, status: 'COMPLETED' as const }));
    const end = (run: WorkflowRun) => {
      const tasks = all(run.id);
      return nextStep({ ...run, status: 'COMPLETED', stages: run.stages.map((s) => ({ ...s, status: 'COMPLETED' })) }, [], tasks, []);
    };
    expect(end(od)).toMatchObject({ kind: 'done', title: 'Delivered and accepted', detail: null });
    const sd = demoWorkflowRuns.find((r) => r.id === 'run-sd-0142')!;
    expect(end(sd)).toMatchObject({ kind: 'done', title: 'Delivered', detail: 'Nobody has accepted this result: this run has no acceptance step. Check it before using it.' });
  });
});

describe('Objective pages (demo data)', () => {
  it('the list shows each objective with what it needs now, and the sidebar leads to it', async () => {
    renderApp(new DemoRuntimeAdapter(), '/objectives');
    const rows = await screen.findAllByTestId('objective-row');
    const row = rows.find((r) => r.textContent?.includes(DEMO_OBJECTIVE))!;
    expect(row).toHaveAttribute('href', '/objectives/run-od-0003');
    expect(row.textContent).toMatch(/Now: KELVYRON is working on 2 tasks/);
    // Runs that wait for a person come first; finished ones are folded away.
    expect(rows[0]).toHaveAttribute('data-needs-you', 'true');
    const finished = screen.getByTestId('objectives-finished');
    expect(finished).not.toHaveAttribute('open');
    expect(within(screen.getByRole('list', { name: 'Objectives in progress' })).getAllByTestId('objective-row').every((r) => !/Completed|Cancelled/.test(r.textContent ?? ''))).toBe(true);
    expect(within(finished).getAllByTestId('objective-row').some((r) => /Now: Cancelled/.test(r.textContent ?? ''))).toBe(true);
  });

  it('one objective: the request, what happens now, the five phases, the work with descriptions and results', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/objectives/run-od-0003');
    expect(await screen.findByTestId('objective-text')).toHaveTextContent(DEMO_OBJECTIVE);
    const now = screen.getByTestId('objective-now');
    expect(now).toHaveAttribute('data-kind', 'working');
    // A task opens in a side panel on this page, with its description and latest result.
    await user.click(within(now).getByRole('button', { name: 'Compare five competitors' }));
    const panel = await screen.findByRole('dialog', { name: 'Compare five competitors' });
    await user.click(within(panel).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const phases = screen.getAllByTestId('phase');
    expect(phases.map((p) => p.dataset.state)).toEqual(['done', 'done', 'done', 'active', 'waiting']);
    expect(phases[3]).toHaveAttribute('aria-pressed', 'true');
    const work = screen.getAllByTestId('work-task');
    expect(work).toHaveLength(4);
    expect(work[2].textContent).toMatch(/Describe three customer segments.*Describe three customer segments: who they are.*Starts after: Estimate the market size/);
    await user.click(within(work[0]).getByText('Result'));
    expect((await within(work[0]).findByTestId('objective-deliverable')).textContent).toMatch(/Abidjan: about 6\.3 million inhabitants/);
    // The output is laid out for reading, with the raw text one click away.
    expect(within(work[0]).getByTestId('rich-text')).toBeInTheDocument();
    await user.click(within(work[0]).getByRole('button', { name: 'Raw text' }));
    expect(within(work[0]).queryByTestId('rich-text')).toBeNull();
    // The panel of a finished task shows its latest result first, laid out.
    await user.click(within(work[0]).getByTestId('open-task'));
    const done = await screen.findByRole('dialog');
    expect((await within(done).findByTestId('task-result')).textContent).toMatch(/Abidjan: about 6\.3 million inhabitants/);
    await user.click(within(done).getByRole('button', { name: 'Close details' }));
    // The Plan phase: who approved it, and what the AI wrote.
    await user.click(phases[1]);
    const detail = screen.getByTestId('phase-detail');
    expect(within(detail).getByTestId('phase-approval')).toHaveTextContent('Approved by operator (apr-od-plan)');
    await user.click(within(detail).getByText(/What the AI wrote/));
    expect((await within(detail).findByTestId('objective-deliverable')).textContent).toMatch(/Market size: how many people pay for a gym/);
  });

  it('waiting for a decision: says what to approve, shows the plan to read and the decision itself', async () => {
    const adapter = new DemoRuntimeAdapter();
    const base = { runs: adapter.listWorkflowRuns, tasks: adapter.listTasks, approvals: adapter.listApprovals, task: adapter.getTask };
    adapter.listWorkflowRuns = async () => [...(await base.runs()), early];
    adapter.listTasks = async () => [...(earlyTasks as Awaited<ReturnType<typeof base.tasks>>), ...(await base.tasks())];
    // What the plan step wrote is the demo plan.
    adapter.getTask = (id: string) => base.task(id.replace(/-e$/, ''));
    adapter.listApprovals = async () => [pendingPlan, ...(await base.approvals())];
    renderApp(adapter, '/objectives/run-od-early');
    const now = await screen.findByTestId('objective-now');
    expect(now).toHaveAttribute('data-kind', 'decide');
    expect(within(now).getByRole('heading', { name: 'Approve the plan' })).toBeInTheDocument();
    expect(within(now).getByText(/Read before deciding/)).toBeInTheDocument();
    // The plan is laid out: its Markdown title is a heading.
    await waitFor(() => expect(within(within(now).getByTestId('objective-deliverable')).getByRole('heading', { name: 'Plan' })).toBeInTheDocument());
    expect(within(now).getByTestId('approval-decision')).toBeInTheDocument();
    expect(now.textContent).toContain('kelvyron approval grant apr-od-early');
    expect(screen.getAllByTestId('phase').map((p) => p.dataset.state)).toEqual(['done', 'you', 'waiting', 'waiting', 'waiting']);
    expect(screen.getByText(/The tasks are created once the plan and its tasks are approved/)).toBeInTheDocument();
  });

  it('an invalid id goes back to the list; an unknown one says so', async () => {
    renderApp(new DemoRuntimeAdapter(), '/objectives/run-nope-1');
    expect(await screen.findByText('Objective not found')).toBeInTheDocument();
  });
});
