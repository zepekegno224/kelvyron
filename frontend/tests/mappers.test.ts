// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { mapProvider, mapSecurityReport, mapRuntimeStatus, mapApproval } from '../src/services/api/mappers';
import { aggregateVerification } from '../src/utils/status';

describe('mappers', () => {
  it('maps unrecognized or missing security statuses to UNKNOWN, never PASS', () => {
    const r = mapSecurityReport({ capabilities: [{ id: 'a', status: 'OK' }, { id: 'b' }, { id: 'c', status: 'secure' }, { id: 'd', status: true }] });
    expect(r.capabilities.map((c) => c.status)).toEqual(['UNKNOWN', 'UNKNOWN', 'UNKNOWN', 'UNKNOWN']);
  });

  it('never carries credentials or unknown fields into the provider model', () => {
    const p = mapProvider({ id: 'anthropic', kind: 'ai', apiKey: 'sk-ant-SECRET', token: 'abc', env: { ANTHROPIC_API_KEY: 'x' } });
    expect(JSON.stringify(p)).not.toContain('SECRET');
    expect(Object.keys(p)).not.toContain('apiKey');
    expect(Object.keys(p)).not.toContain('token');
  });

  it('defaults provider auth and availability to UNKNOWN', () => {
    const p = mapProvider({ id: 'x', auth: 'logged-in', availability: 'yes' });
    expect(p.auth).toBe('UNKNOWN');
    expect(p.availability).toBe('UNKNOWN');
  });

  it('treats capabilities as disabled unless strictly true', () => {
    // Five capabilities were added (missions, webAuth, agentQuestions, usage, providerConfig); same strict rule.
    // taskRuns and executionCancel were added; same strict rule.
    // workflowRuns (Run the workflow from the web) was added; same strict rule.
    const s = mapRuntimeStatus({ capabilities: { events: 'true', approvalDecisions: 1, missions: 'yes', webAuth: {}, agentQuestions: null, usage: 'true', providerConfig: 1, taskRuns: 'true', executionCancel: 1, workflowRuns: 'true', deliverableExport: 'true' } });
    expect(s.capabilities).toEqual({ events: false, approvalDecisions: false, missions: false, webAuth: false, agentQuestions: false, usage: false, providerConfig: false, projectSettings: false, taskRuns: false, executionCancel: false, workflowRuns: false, deliverableExport: false, deliverableApproval: false, taskReview: false, securitySelfTest: false });
    expect(mapRuntimeStatus({ capabilities: { workflowRuns: true } }).capabilities.workflowRuns).toBe(true);
    expect(s.available).toBe(false);
  });

  it('maps an unknown approval class to SENSITIVE (the runtime rule for unknown operations)', () => {
    expect(mapApproval({ id: 'apr-1', class: 'WHATEVER' }).class).toBe('SENSITIVE');
  });
});

describe('aggregateVerification', () => {
  it('is PASS only when everything passed', () => {
    expect(aggregateVerification(['PASS', 'PASS'])).toBe('PASS');
    expect(aggregateVerification(['PASS', 'UNKNOWN'])).toBe('UNKNOWN');
    expect(aggregateVerification(['PASS', 'SKIP'])).toBe('UNKNOWN');
    expect(aggregateVerification(['PASS', 'FAIL', 'UNKNOWN'])).toBe('FAIL');
    expect(aggregateVerification([])).toBe('UNKNOWN');
  });
});
