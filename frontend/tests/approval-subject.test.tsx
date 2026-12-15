// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
});
