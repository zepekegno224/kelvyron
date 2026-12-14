// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { StageGraph } from '../src/components/workflows/StageGraph';
import { deriveStageStates, notableDependencies, stageColumns } from '../src/components/workflows/stageState';
import { demoApprovals, demoTasks, demoWorkflowRuns } from '../src/services/demo/demo-data';
import type { WorkflowStage } from '../src/types/domain';

const st = (key: string, status: WorkflowStage['status'], dependsOn: string[] = [], extra: Partial<WorkflowStage> = {}): WorkflowStage =>
  ({ key, title: key, kind: 'SEQUENTIAL', status, taskIds: [], agents: [], dependsOn, ...extra });

describe('stage state derivation', () => {
  it('treats BLOCKED behind unfinished predecessors as waiting', () => {
    const s = deriveStageStates([st('a', 'COMPLETED'), st('b', 'RUNNING', ['a']), st('c', 'BLOCKED', ['b']), st('d', 'BLOCKED', ['c'])]);
    expect([...s.values()]).toEqual(['done', 'running', 'waiting', 'waiting']);
  });

  it('marks stages blocked when a predecessor failed, transitively', () => {
    const s = deriveStageStates([st('a', 'FAILED'), st('b', 'BLOCKED', ['a']), st('c', 'DRAFT', ['b'])]);
    expect(s.get('b')).toBe('blocked');
    expect(s.get('c')).toBe('blocked');
  });

  it('marks a pending gate blocked, while stages behind it only wait', () => {
    const s = deriveStageStates([st('g', 'REVIEW', [], { gate: 'g1' }), st('n', 'DRAFT', ['g'])]);
    expect(s.get('g')).toBe('blocked');
    expect(s.get('n')).toBe('waiting');
    expect(deriveStageStates([st('g', 'BLOCKED', [], { gate: 'g1' })], ['gate g1 waits']).get('g')).toBe('blocked');
  });

  it('keeps unrecognized status unknown, never done', () => {
    expect(deriveStageStates([st('x', 'WEIRD' as never)]).get('x')).toBe('unknown');
  });

  it('lists only non trivial dependencies and stacks parallel stages', () => {
    const stages = [st('a', 'COMPLETED'), st('b', 'RUNNING', ['a']), st('c', 'RUNNING', ['a']), st('d', 'BLOCKED', ['b', 'c'])];
    expect(notableDependencies(stages, 1)).toEqual([]);
    expect(notableDependencies(stages, 2)).toEqual(['a']);
    expect(notableDependencies(stages, 3)).toEqual(['b', 'c']);
    expect(stageColumns(stages).map((c) => c.map((x) => x.key))).toEqual([['a'], ['b', 'c'], ['d']]);
  });
});

function renderRun(id: string) {
  const run = demoWorkflowRuns.find((r) => r.id === id)!;
  return render(
    <MemoryRouter>
      <StageGraph stages={run.stages} tasks={demoTasks} current={run.currentStage} approvals={demoApprovals} blockers={run.blockers} />
    </MemoryRouter>,
  );
}

describe('StageGraph', () => {
  it('sets aria-current on the current stage of the stepper', () => {
    renderRun('run-sd-0142');
    const stepper = screen.getByRole('list', { name: 'Workflow stages' });
    const current = within(stepper).getAllByRole('listitem').filter((li) => li.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAttribute('data-stage', 'implement');
    expect(screen.getByText('3 of 6 stages')).toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Stage 4 of 6: Implement')).toBeInTheDocument();
  });

  it('shows downstream stages as waiting, not blocked', () => {
    renderRun('run-sd-0142');
    expect(document.querySelector('[data-row="verify"]')).toHaveAttribute('data-state', 'waiting');
  });

  it('collapses completed stages and expands them on demand', async () => {
    const user = userEvent.setup();
    renderRun('run-sd-0142');
    const btn = screen.getByRole('button', { name: 'Discover' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Discover billing-api codebase' })).toBeNull();
    await user.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'Discover billing-api codebase' })).toHaveAttribute('href', '/tasks?id=task-sd-discover');
    expect(screen.getByRole('button', { name: 'Implement' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('expands the current stage and the next one, collapsing later stages', () => {
    renderRun('run-sd-0142');
    expect(screen.getByRole('button', { name: 'Implement' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Verify' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Review' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('links a pending gate to its approval', () => {
    renderRun('run-sl-0007');
    expect(screen.getByRole('link', { name: 'Review in Approvals' })).toHaveAttribute('href', '/approvals?id=apr-1b9e04');
    expect(document.querySelector('[data-row="gate-idea"]')).toHaveAttribute('data-state', 'blocked');
    expect(document.querySelector('[data-row="discovery"]')).toHaveAttribute('data-state', 'waiting');
  });

  it('marks a stage after a failed one as blocked', () => {
    renderRun('run-cr-0031');
    expect(document.querySelector('[data-row="consolidate"]')).toHaveAttribute('data-state', 'blocked');
    expect(screen.getByText('Depends on Implement, Review')).toBeInTheDocument();
  });
});
