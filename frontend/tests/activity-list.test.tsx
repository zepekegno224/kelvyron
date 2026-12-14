// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ActivityList } from '../src/components/shared/ActivityList';
import type { ActivityEvent } from '../src/types/domain';

const base = { subject: null, securityCritical: false, at: new Date().toISOString() };
const events = [
  { ...base, id: 'e1', type: 'agent.started', severity: 'info', message: 'Routine event' },
  { ...base, id: 'e2', type: 'approval.requested', severity: 'warning', message: 'Needs a look', securityCritical: true },
] as unknown as ActivityEvent[];

describe('ActivityList', () => {
  it('shows a visible badge only for non-info severities, keeping info for screen readers', () => {
    render(<ActivityList events={events} />);
    expect(screen.getByText('Warning')).toBeInTheDocument();
    expect(screen.getByText('Severity: info')).toHaveClass('sr-only');
    expect(screen.getByText('Security')).toBeInTheDocument();
  });
});
