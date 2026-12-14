// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { describe, expect, it } from 'vitest';
import { demoActivity, demoAgents, demoApprovals, demoProjects, demoProviders, demoSecurityReport, demoWorkflowRuns } from '../src/services/demo/demo-data';
import { briefToText, buildBrief } from '../src/utils/brief';
import { needsAttention } from '../src/utils/attention';
import { nextRowIndex, priorityTier } from '../src/components/tasks/TicketList';

const full = () => buildBrief({
  approvals: demoApprovals, projects: demoProjects, runs: demoWorkflowRuns, security: demoSecurityReport,
  events: demoActivity, agents: demoAgents, providers: demoProviders, lastVisit: null, now: Date.now(),
});

describe('needsAttention', () => {
  it('counts pending approvals and failed checks once, with a label saying what is counted', () => {
    const a = needsAttention(demoApprovals, demoSecurityReport);
    expect(a.count).toBe(a.pending.length + a.failing.length);
    expect(a.label).toBe(`${a.pending.length} approvals waiting, 1 safety check failed`);
    expect(needsAttention(undefined, undefined)).toMatchObject({ count: 0, label: '0 approvals waiting' });
  });
  it('agrees with the Brief count', () => {
    expect(full().needCount).toBe(needsAttention(demoApprovals, demoSecurityReport).count);
  });
});

describe('buildBrief', () => {
  it('orders decisions by risk and summarises in one sentence', () => {
    const m = full();
    expect(m.pending?.[0].class).toBe('DESTRUCTIVE');
    // Phase 6: the demo gained one objective-delivery run (11 tasks, 7 completed, 2 running; 2 decided approvals; 3 deliverables).
    expect(m.summary).toMatch(/^3 requests need your decision; 4 workflows are in progress, 2 of them stuck; 1 safety check failed\.$/);
  });
  it('says which part could not be read instead of reassuring', () => {
    const m = buildBrief({ approvals: demoApprovals, projects: demoProjects, runs: demoWorkflowRuns, lastVisit: null });
    expect(m.summary).toMatch(/safety checks could not be read\.$/);
    expect(m.summary).not.toMatch(/passed/);
    expect(m.securityRead).toBe(false);
    expect(buildBrief({ lastVisit: null }).summary).toMatch(/^Requests waiting for a decision could not be read; workflow progress could not be read/);
  });
});

describe('briefToText', () => {
  it('lists every change and no button labels', () => {
    const m = full();
    const text = briefToText(m, 'now');
    expect(text.startsWith('Brief\nGenerated now.')).toBe(true);
    for (const title of ['Needs you now', 'Where projects stand', 'What changed', 'Coming up', 'Agents and resources']) expect(text).toContain(`\n${title}\n`);
    expect(m.changes!.length).toBeGreaterThan(4);
    expect(text.match(/^- /gm)!.length).toBeGreaterThanOrEqual(m.changes!.length);
    expect(text).not.toMatch(/Show \d+ more|Copy as text|Read the full request/);
    expect(text).toContain('Safety: one check failed');
  });
});

describe('ticket list helpers', () => {
  it('moves with arrows, Home and End, and enters a group from its header', () => {
    expect(nextRowIndex('ArrowDown', 0, 5)).toBe(1);
    expect(nextRowIndex('ArrowDown', 4, 5)).toBe(4);
    expect(nextRowIndex('ArrowUp', 0, 5)).toBe(0);
    expect(nextRowIndex('Home', 3, 5)).toBe(0);
    expect(nextRowIndex('End', 0, 5)).toBe(4);
    expect(nextRowIndex('ArrowDown', -1, 5, 3)).toBe(3);
    expect(nextRowIndex('ArrowUp', -1, 5, 3)).toBeNull();
    expect(nextRowIndex('a', 0, 5)).toBeNull();
    expect(nextRowIndex('Home', -1, 0)).toBeNull();
  });
  it('names priority tiers', () => {
    expect(priorityTier(90).label).toBe('High');
    expect(priorityTier(50).label).toBe('Medium');
    expect(priorityTier(10).label).toBe('Low');
  });
});
