// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Task annotations in the UI: due dates, comments and decisions, acceptance criterion status and the
// link from a blocked task to its approval request. Mapping is defensive and comment text is only
// ever rendered as text.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { dueDate, mapTask, mapTaskDetail, mapTaskGraph, mapTaskHistoryItem } from '../src/services/api/mappers';
import { buildTaskDetail, explainTask, interventionFor } from '../src/utils/taskGraph';
import { dueInfo } from '../src/utils/format';
import type { Approval, Task } from '../src/types/domain';
import { fakeHttp, renderApp } from './helpers';

const mk = (id: string, extra: Partial<Task> = {}): Task => ({
  id, title: id, objective: '', projectId: 'p', type: 'generic', mode: 'GENERIC_MODE', status: 'READY', priority: 50, assignedAgent: null, provider: null,
  dependencies: [], expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null, attempts: 0, history: [], createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra,
});

describe('annotation mappers', () => {
  it('accepts ISO 8601 due dates only', () => {
    for (const ok of ['2027-01-31', '2027-01-31T10:00Z', '2027-01-31T10:00:00.5+02:00']) expect(dueDate(ok)).toBe(ok);
    for (const bad of ['tomorrow', '2027-1-1', '2027-01-31T10:00', '<b>2027</b>', 'x'.repeat(50), 20270131, null]) expect(dueDate(bad)).toBeNull();
  });

  it('maps task summaries, absent fields as empty values', () => {
    const t = mapTask({ id: 'task-1', dueAt: '2027-02-01', commentCount: 3, decisionCount: 1, criteriaSummary: { total: 2, met: 1, notMet: -4 }, interventionApprovalId: 'apr-9' });
    expect(t).toMatchObject({ dueAt: '2027-02-01', commentCount: 3, decisionCount: 1, criteriaSummary: { total: 2, met: 1, notMet: 0 }, interventionApprovalId: 'apr-9' });
    const legacy = mapTask({ id: 'task-2' });
    expect(legacy).toMatchObject({ dueAt: null, commentCount: 0, criteriaSummary: null, interventionApprovalId: null });
    expect(mapTask({ id: 'task-3', interventionApprovalId: 'javascript:alert(1)' }).interventionApprovalId).toBeNull();
  });

  it('maps comments, criteria and the intervention defensively, with caps', () => {
    const d = mapTaskDetail({
      task: { id: 'task-1', status: 'BLOCKED' },
      comments: [{ id: 'c1', kind: 'weird', text: 'x'.repeat(5000), by: 'human', at: '2027-01-01T00:00:00Z', extra: 'SECRET' }, { id: 'c2', kind: 'decision', text: 'ship it' }],
      commentsTotal: 2,
      acceptanceCriteriaStatus: [{ index: 0, criterion: 'tests pass', status: 'MET', by: 'human' }, { index: 1, criterion: 'docs', status: 'DONE' }],
      intervention: { kind: 'approval', approvalId: 'apr-1', found: true, status: 'PENDING', action: 'deploy', target: 'prod' },
    });
    expect(d.comments[0]).toMatchObject({ kind: 'comment', by: 'human' });
    expect(d.comments[0].text).toHaveLength(2000);
    expect(d.comments[1]).toMatchObject({ kind: 'decision', by: 'unknown', at: null });
    expect(JSON.stringify(d)).not.toContain('SECRET');
    expect(d.acceptanceCriteriaStatus.map((c) => c.status)).toEqual(['MET', 'PENDING']);
    expect(d.intervention).toMatchObject({ approvalId: 'apr-1', found: true, status: 'PENDING' });
    expect(mapTaskDetail({ task: { id: 'task-1' }, intervention: { approvalId: '../x' } }).intervention).toBeNull();
    const old = mapTaskDetail({ task: { id: 'task-1' }, notTracked: ['deadline', 'comments'] });
    expect(old.comments).toEqual([]); expect(old.acceptanceCriteriaStatus).toEqual([]); expect(old.notTracked).toEqual(['deadline', 'comments']);
  });

  it('maps comment history entries and graph node annotations', () => {
    expect(mapTaskHistoryItem({ id: 'h', kind: 'comment', type: 'decision', by: 'human', message: 'go' })).toMatchObject({ kind: 'comment', type: 'decision', message: 'go' });
    expect(mapTaskHistoryItem({ id: 'h', kind: 'other' }).kind).toBe('audit');
    const g = mapTaskGraph({ nodes: [{ id: 'task-1', status: 'BLOCKED', dueAt: '2027-01-01', interventionApprovalId: 'apr-2' }, { id: 'task-2', dueAt: 'soon' }] });
    expect(g.nodes[0]).toMatchObject({ dueAt: '2027-01-01', interventionApprovalId: 'apr-2' });
    expect(g.nodes[1].dueAt).toBeNull();
  });
});

describe('due dates and interventions (pure)', () => {
  const now = Date.parse('2027-01-10T12:00:00Z');
  it('a calendar date is due at the end of that day; finished tasks are never overdue', () => {
    expect(dueInfo('2027-01-10', false, now)?.overdue).toBe(false);
    expect(dueInfo('2027-01-09', false, now)?.overdue).toBe(true);
    expect(dueInfo('2027-01-09', true, now)?.overdue).toBe(false);
    expect(dueInfo('2027-01-09', false, now)?.label).toMatch(/^Overdue/);
    expect(dueInfo(null)).toBeNull(); expect(dueInfo('garbage')).toBeNull();
  });

  it('links a blocked task to its approval, and explains a decided request', () => {
    const approvals = [{ id: 'apr-1', status: 'APPROVED', action: 'deploy', target: 'prod' } as Approval];
    const t = mk('task-a', { status: 'BLOCKED', blockedReason: 'awaiting approval apr-1 (deploy on prod)' });
    expect(interventionFor(t, approvals)).toMatchObject({ approvalId: 'apr-1', found: true, status: 'APPROVED' });
    expect(interventionFor({ ...t, status: 'READY' }, approvals)).toBeNull();
    const d = buildTaskDetail([t], 'task-a', { approvals, missions: [], deliverables: [] });
    const r = explainTask(d).reasons.find((x) => x.kind === 'approval');
    expect(r).toMatchObject({ needsPerson: false, command: 'kelvyron task unblock task-a' });
    expect(d.notTracked).toEqual([]);
  });
});

describe('task drawer shows annotations', () => {
  it('demo: due date, criteria status, comments and decisions', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-sd-plan');
    const dialog = await screen.findByRole('dialog', { name: 'Plan invoice export implementation' });
    const insight = await within(dialog).findByTestId('task-insight');
    expect(insight).toHaveTextContent('Acceptance criteria (2 of 2 met)');
    const comments = within(insight).getByRole('list', { name: 'Comments' });
    expect(comments).toHaveTextContent('Decision');
    expect(comments).toHaveTextContent('Export as CSV first');
  });

  it('a criterion nobody marked shows what the result says, and a mark comes before it', async () => {
    const base = { by: null, at: null, note: null };
    class Reported extends DemoRuntimeAdapter {
      getTask = async (id: string) => ({
        ...(await new DemoRuntimeAdapter().getTask(id)),
        acceptanceCriteriaStatus: [
          { ...base, index: 0, criterion: 'reported', status: 'PENDING' as const, outcome: 'MET' as const },
          { ...base, index: 1, criterion: 'verified', status: 'PENDING' as const, outcome: 'MET' as const, checked: true },
          { ...base, index: 2, criterion: 'marked otherwise', status: 'NOT_MET' as const, by: 'human', outcome: 'MET' as const },
          { ...base, index: 3, criterion: 'set back to pending', status: 'PENDING' as const, by: 'human', outcome: 'MET' as const },
        ],
      });
    }
    renderApp(new Reported(), '/tasks?id=task-sd-plan');
    const dialog = await screen.findByRole('dialog', { name: 'Plan invoice export implementation' });
    const insight = await within(dialog).findByTestId('task-insight');
    expect(insight).toHaveTextContent('Acceptance criteria (2 of 4 met)');
    const items = within(within(insight).getByRole('list', { name: 'Acceptance criteria status' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.split(':')[0])).toEqual(['Met', 'Met', 'Not met', 'Not checked']);
    expect(items[1]).toHaveTextContent('Checked by KELVYRON');
    expect(items[0]).not.toHaveTextContent('Checked by KELVYRON');
    expect(insight).toHaveTextContent('A criterion nobody marked shows what the result of the task reports');
  });

  it('demo: a blocked task names the approval it waits for, with its status', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?id=task-cr-consolidate');
    const dialog = await screen.findByRole('dialog', { name: 'Consolidate review findings' });
    expect(await within(dialog).findByTestId('intervention')).toHaveTextContent('Request approved: git.merge.worktree on edge-infra/main');
    expect(within(dialog).getByRole('complementary', { name: 'Ticket properties' })).toHaveTextContent('Waiting forapr-3a1f90');
  });

  it('renders comment text as text, never as HTML', async () => {
    class Hostile extends DemoRuntimeAdapter {
      getTask = async (id: string) => {
        const d = await new DemoRuntimeAdapter().getTask(id);
        return { ...d, comments: [{ id: 'c1', kind: 'comment' as const, text: '<img src=x onerror="window.__pwned=1"><b>bold</b>', by: '<i>me</i>', at: null }], commentsTotal: 1 };
      };
    }
    renderApp(new Hostile(), '/tasks?id=task-sd-plan');
    const dialog = await screen.findByRole('dialog', { name: 'Plan invoice export implementation' });
    const comments = await within(dialog).findByRole('list', { name: 'Comments' });
    expect(comments).toHaveTextContent('<img src=x onerror="window.__pwned=1"><b>bold</b>');
    expect(comments.querySelector('img, b, i')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('HTTP adapter: a task detail from the runtime carries the annotations', async () => {
    const { adapter } = fakeHttp({
      '/tasks/task-1': { task: { id: 'task-1', status: 'READY', acceptanceCriteria: ['a'], dueAt: '2027-05-01' }, comments: [{ id: 'c', kind: 'comment', text: 'hello', by: 'human', at: '2027-01-01T00:00:00Z' }], commentsTotal: 1, acceptanceCriteriaStatus: [{ index: 0, criterion: 'a', status: 'NOT_MET', outcome: 'MET', checked: true }], intervention: null, notTracked: [] },
    });
    const d = await adapter.getTask('task-1');
    expect(d.task.dueAt).toBe('2027-05-01');
    expect(d.comments[0].text).toBe('hello');
    expect(d.acceptanceCriteriaStatus[0]).toMatchObject({ status: 'NOT_MET', outcome: 'MET', checked: true });
  });
});
