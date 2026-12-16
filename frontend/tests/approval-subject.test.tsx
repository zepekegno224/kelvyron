// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RuntimeProvider } from '../src/app/providers';
import { fakeHttp } from './helpers';
import { mapApproval } from '../src/services/api/mappers';
import { ApprovalSubjectView } from '../src/components/approvals/ApprovalSubject';

// Shape served by runtime/api/server.mjs approvalView (subject read from the targeted task or run).
const base = {
  id: 'apr-mxo5oz3k-7989a4e7', status: 'APPROVED', action: 'agent.execute', class: 'SENSITIVE', target: 'task:task-mxo58wve-6ba4a5d4',
  environment: 'local', scope: 'task:task-mxo58wve-6ba4a5d4', requestedBy: 'autopilot', requestedAt: '2026-12-15T03:42:58.700Z', expiresAt: null,
  taskId: 'task-mxo58wve-6ba4a5d4', context: 'Requester reason (unverified): Covered by the autonomy mandate', auditRef: null, decidedBy: 'aetherieus', integrity: 'VALID',
};
const task = { kind: 'task', id: 'task-mxo58wve-6ba4a5d4', title: 'Define market positioning', objective: 'Define market positioning and brand strategy', type: 'deliverable',
  status: 'COMPLETED', agent: 'growth-manager', plannedProvider: 'codex', readOnly: true, deliverable: 'Positioning Statement', files: [], acceptanceCriteria: ['Positioning Statement produced'], runId: 'run-mxo58wuw-6b3d390c' };
const run = { kind: 'run', id: 'run-mxo58wuw-6b3d390c', workflowId: 'marketing-strategy', objective: 'Marketing strategy for the launch', status: 'RUNNING', budgetUsd: 5, tasks: 3,
  mandateScope: 'The agents may run the tasks of this objective in the sandbox. They may not push or deploy.' };
const view = (subject: unknown) => render(<MemoryRouter><ApprovalSubjectView subject={mapApproval({ ...base, subject }).subject} /></MemoryRouter>);

describe('what an approval lets happen', () => {
  it('an agent run shows its task: objective, agent and provider, read-only, criteria, run', () => {
    view(task);
    const box = screen.getByTestId('approval-subject');
    expect(within(box).getByText('What you approve')).toBeInTheDocument();
    expect(within(box).getByRole('link', { name: 'Define market positioning' })).toHaveAttribute('href', '/tasks?id=task-mxo58wve-6ba4a5d4');
    expect(box).toHaveTextContent('Define market positioning and brand strategy');
    expect(box).toHaveTextContent('growth-manager on codex (as configured)');
    expect(box).toHaveTextContent('Read-only: it cannot change any file');
    expect(box).toHaveTextContent('Positioning Statement produced');
    expect(within(box).getByRole('link', { name: 'run-mxo58wuw-6b3d390c' })).toBeInTheDocument();
    view({ ...task, readOnly: false, files: ['src/report.mjs'] });
    expect(screen.getAllByTestId('approval-subject')[1]).toHaveTextContent('It can change files of the project');
  });

  it('a mandate shows the run, its budget and what the agents may and may not do', () => {
    view(run);
    const box = screen.getByTestId('approval-subject');
    expect(box).toHaveTextContent('marketing-strategy');
    expect(box).toHaveTextContent('$5');
    expect(box).toHaveTextContent('They may not push or deploy.');
  });

  it('no subject, or a malformed one, shows nothing; a missing task says so', () => {
    expect(mapApproval(base).subject).toBeNull();
    expect(mapApproval({ ...base, subject: { kind: 'file', id: 'x' } }).subject).toBeNull();
    expect(mapApproval({ ...base, subject: { ...task, id: '../etc' } }).subject).toBeNull();
    view({ kind: 'task', id: 'task-gone-1', missing: true });
    expect(screen.getByTestId('approval-subject')).toHaveTextContent('is no longer in this project');
  });

  it('a decision gate shows what it checks, the work to review with readable deliverables, and what it starts', async () => {
    const gate = { kind: 'gate', id: 'task-mxo2w2ey-6d3d18f0', title: 'Business idea validation', objective: 'Decide whether the idea is worth pursuing',
      acceptanceCriteria: ['The problem is real and named'], status: 'BLOCKED', runId: 'run-mxo2w2dn-53067a2b', workflowId: 'startup-delivery', runObjective: 'Launch an HR SaaS',
      reviewed: [
        { id: 'task-mxo2w2ed-8d5d599e', title: 'Assess the initial idea', type: 'deliverable', status: 'COMPLETED', summary: 'The idea is sound.', deliverables: [{ id: 'dlv-mxo31b1o-ef34950e', name: 'Startup Brief', version: 1, status: 'DRAFT' }, { id: '../x', name: 'bad', version: 1 }] },
        { id: 'task-mxo2w2eq-78a34193', title: 'Identify the problem and who has it', type: 'deliverable', status: 'COMPLETED', summary: null, deliverables: [] },
        { id: 'evil', title: 'dropped' },
      ],
      unlocks: [{ id: 'task-mxo2w2f7-047d1670', title: 'Plan and synthesize customer discovery', type: 'research' }] };
    const subject = mapApproval({ ...base, action: 'decision.approve', target: 'gate:run-mxo2w2dn-53067a2b:business-idea-validation', subject: gate }).subject;
    expect(subject?.reviewed).toHaveLength(2);
    expect(subject?.reviewed?.[0].deliverables).toHaveLength(1);
    const { adapter } = fakeHttp({ '/deliverables/dlv-mxo31b1o-ef34950e/versions/1/content': { deliverableId: 'dlv-mxo31b1o-ef34950e', version: 1, contentType: 'text/markdown', text: '# Startup Brief\n\nHR for small firms.' } });
    render(<MemoryRouter><RuntimeProvider adapter={adapter}><ApprovalSubjectView subject={subject} /></RuntimeProvider></MemoryRouter>);
    const box = screen.getByTestId('approval-subject');
    expect(within(box).getByRole('link', { name: 'Business idea validation' })).toHaveAttribute('href', '/tasks?id=task-mxo2w2ey-6d3d18f0');
    expect(box).toHaveTextContent('Decide whether the idea is worth pursuing');
    expect(box).toHaveTextContent('The problem is real and named');
    expect(box).toHaveTextContent('Launch an HR SaaS');
    const work = screen.getAllByTestId('gate-reviewed-task');
    expect(work).toHaveLength(2);
    expect(work[0]).toHaveTextContent('The idea is sound.');
    expect(work[1]).toHaveTextContent('No deliverable was saved by this task.');
    expect(within(screen.getByTestId('gate-work')).getByRole('link', { name: 'Plan and synthesize customer discovery' })).toBeInTheDocument();
    await userEvent.setup().click(within(work[0]).getByRole('button', { name: /Read Startup Brief/ }));
    expect(await screen.findByTestId('gate-deliverable')).toHaveTextContent('HR for small firms.');
  });
});
