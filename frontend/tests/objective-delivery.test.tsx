// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Objective delivery: the run lists the tasks created from an approved breakdown after the steps of
// its definition (keys "work:<key>"), and each decision gate of a real run finds its approval, whose
// target is "gate:<runId>:<gate>", so a gate waiting for a person shows as pending.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StageGraph } from '../src/components/workflows/StageGraph';
import { gateInfo } from '../src/components/workflows/stageState';
import { mapWorkflowRun } from '../src/services/api/mappers';
import type { Approval } from '../src/types/domain';

const stage = (key: string, extra: Record<string, unknown> = {}) => ({ key, title: key, kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: [], agents: [], dependsOn: [], gate: null, ...extra });
const RUN = mapWorkflowRun({
  id: 'run-od-1', workflowId: 'objective-delivery', name: 'Objective delivery', status: 'WAITING_APPROVAL',
  stages: [
    stage('breakdown', { agents: ['project-manager'] }),
    stage('breakdown-approval', { gate: 'breakdown-approval', dependsOn: ['breakdown'] }),
    stage('create-tasks', { dependsOn: ['breakdown-approval'] }),
    stage('work:outline', { title: 'Write the outline', agents: ['content-writer'] }),
    stage('work:draft', { title: 'Write the draft', agents: ['content-writer'], dependsOn: ['work:outline'] }),
    stage('delivery-acceptance', { title: 'Human acceptance of the delivered work', status: 'BLOCKED', gate: 'delivery-acceptance', dependsOn: ['work:draft'] }),
  ],
});
const approval = (id: string, target: string, status: string) => ({ id, target, status, action: 'decision.approve' } as unknown as Approval);

describe('objective delivery run', () => {
  it('keeps the created stages with their dependencies', () => {
    expect(RUN.stages.map((s) => s.key)).toEqual(['breakdown', 'breakdown-approval', 'create-tasks', 'work:outline', 'work:draft', 'delivery-acceptance']);
    expect(RUN.stages[4].dependsOn).toEqual(['work:outline']);
    expect(RUN.stages[5].gate).toBe('delivery-acceptance');
  });

  it('a gate finds its approval by the run target, and not the same gate of another run', () => {
    const gate = RUN.stages[5];
    const mine = approval('apr-1', 'gate:run-od-1:delivery-acceptance', 'PENDING');
    const other = approval('apr-2', 'gate:run-other-2:delivery-acceptance', 'PENDING');
    expect(gateInfo(gate, [other, mine], RUN.id)).toEqual({ state: 'pending', approval: mine });
    expect(gateInfo(gate, [other], RUN.id).approval).toBeNull();
    expect(gateInfo(gate, [mine]).approval, 'without the run id only the bare gate name matches').toBeNull();
    expect(gateInfo(RUN.stages[1], [approval('apr-3', 'gate:run-od-1:breakdown-approval', 'CONSUMED')], RUN.id).state).toBe('approved');
  });

  it('the run page shows the pending acceptance gate and the created tasks', () => {
    render(<MemoryRouter><StageGraph stages={RUN.stages} tasks={[]} current="delivery-acceptance" runId={RUN.id} expandAll
      approvals={[approval('apr-1', 'gate:run-od-1:delivery-acceptance', 'PENDING')]} /></MemoryRouter>);
    expect(screen.getAllByText('Write the draft').length).toBeGreaterThan(0);
    const gate = document.querySelector('[data-gate="delivery-acceptance"]');
    expect(gate?.textContent).toMatch(/pending|waiting/i);
  });
});
