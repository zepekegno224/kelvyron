// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { mapApproval } from '../src/services/api/mappers';
import { ApprovalCard } from '../src/components/approvals/ApprovalCard';

// Live payload shape served by `bootstrap serve` (runtime/api/server.mjs approvalView), E2E 2026-12-13.
const live = {
  id: 'apr-mxm5etbt-1483128b', status: 'PENDING', action: 'deploy.production', class: 'SENSITIVE', target: 'prod-cluster',
  environment: 'local', scope: 'prod-cluster', requestedBy: 'cli', requestedAt: '2026-12-13T17:59:32.345Z', expiresAt: null,
  taskId: 'task-mxm5eslo-de1e29e2', context: 'Requester reason (unverified): E2E', auditRef: 'aud-mxm5etbw-abac9d76', decidedBy: null,
  integrity: 'VALID',
};

describe('approval integrity (API field integrity)', () => {
  it('keeps the integrity reported by the runtime', () => {
    expect(mapApproval(live).integrity).toBe('VALID');
    expect(mapApproval({ ...live, integrity: 'TAMPERED' }).integrity).toBe('TAMPERED');
  });

  it('never reports an unknown or missing value as VALID', () => {
    expect(mapApproval({ ...live, integrity: 'ok' }).integrity).toBe('UNKNOWN');
    const { integrity: _omit, ...older } = live;
    expect(mapApproval(older).integrity).toBe('UNKNOWN');
  });

  it('warns on a tampered pending approval card, and only then', () => {
    const { rerender } = render(<ApprovalCard approval={mapApproval(live)} selected={false} onOpen={() => {}} />);
    expect(screen.queryByText(/Integrity check failed/)).toBeNull();
    rerender(<ApprovalCard approval={mapApproval({ ...live, integrity: 'TAMPERED' })} selected={false} onOpen={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Integrity check failed/);
  });
});
