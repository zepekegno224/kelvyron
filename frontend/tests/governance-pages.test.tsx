// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Phase 5, visible governance: the audit log and its integrity check, decisions and operational
// memory, and the Execution Guard rules, read only, from GET /audit, /audit/integrity, /knowledge
// and /policies (demo data and the HTTP adapter).
import { describe, expect, it } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mapAuditEntry, mapAuditIntegrity, mapKnowledge, mapPolicies } from '../src/services/api/mappers';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { isDecision } from '../src/pages/DecisionsPage';
import { fakeHttp, renderApp } from './helpers';

const integrity = (extra: Record<string, unknown> = {}) => ({ valid: true, entries: 3, reason: null, brokenAt: null, signed: true, anchored: true, unauthenticatedLegacyEntries: 0, acknowledgedIncidents: 0, pendingRecovery: false, lastEntryAt: '2026-12-14T10:00:00.000Z', checkedAt: '2026-12-14T10:05:00.000Z', ...extra });
const entry = (seq: number, extra: Record<string, unknown> = {}) => ({ id: `ev-${seq}`, seq, at: '2026-12-14T10:00:00.000Z', type: 'task.transition', actor: 'cli', data: '{"taskId":"task-1"}', hash16: null, hash: 'a1b2c3d4e5f60718', prev: '0718a1b2c3d4e5f6', signed: true, ...extra });
const page = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, limit: 50, total: items.length, truncated: false, nextCursor: null, statusCounts: null, ...extra });

describe('governance mappers', () => {
  it('audit entries keep allowlisted fields; data stays text; bad hashes are dropped', () => {
    const e = mapAuditEntry({ ...entry(4), secret: 'x', hash: 'not-hex!' });
    expect(Object.keys(e).sort()).toEqual(['actor', 'at', 'data', 'hash', 'id', 'prev', 'seq', 'signed', 'type']);
    expect([e.seq, e.hash, e.data]).toEqual([4, null, '{"taskId":"task-1"}']);
    expect(mapAuditEntry(entry(1, { type: 'a‮b' })).type).not.toContain('‮');
  });

  it('integrity needs an explicit boolean; anything else is not a report', () => {
    expect(() => mapAuditIntegrity({ entries: 3 })).toThrow();
    const broken = mapAuditIntegrity(integrity({ valid: false, brokenAt: 2, reason: 'hash mismatch at entry 2' }));
    expect([broken.valid, broken.brokenAt, broken.reason]).toEqual([false, 2, 'hash mismatch at entry 2']);
    expect(mapAuditIntegrity(integrity({ brokenAt: -1, entries: 'many' }))).toMatchObject({ brokenAt: null, entries: 0 });
  });

  it('knowledge refuses unknown statuses, odd kinds and malformed references', () => {
    const k = mapKnowledge({ id: 'kn-1', kind: 'Strategic Decision', statement: 's', status: 'TRUSTED', source: 'human', by: 'op', approvalId: '../x', taskId: 'task-<b>', runId: 'run-a-1', version: 0, history: [] });
    expect([k.kind, k.status, k.approvalId, k.taskId, k.runId, k.version]).toEqual(['unknown', 'UNVERIFIED', null, null, 'run-a-1', 1]);
    expect(isDecision({ ...k, kind: 'strategic-decision' })).toBe(true);
    expect(isDecision({ ...k, kind: 'lesson' })).toBe(false);
  });

  it('policies: unknown classes read as SENSITIVE, malformed actions are dropped', () => {
    const p = mapPolicies({ unknownClass: 'SENSITIVE', neverPreauthorizable: ['DESTRUCTIVE'], classes: [{ class: 'READ_ONLY', requiresApproval: false, description: 'Reads only.', operations: 1 }],
      operations: [{ action: 'fs.read', class: 'READ_ONLY', requiresApproval: false }, { action: 'rm -rf', class: 'READ_ONLY' }, { action: 'x.y', class: 'WEIRD', requiresApproval: true }], preAuthorized: [] });
    expect(p.operations.map((o) => [o.action, o.class])).toEqual([['fs.read', 'READ_ONLY'], ['x.y', 'SENSITIVE']]);
    expect(() => mapPolicies({})).toThrow();
  });
});

describe('Audit page', () => {
  it('shows the integrity check and the log (demo data), and filters by type on the server', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/audit');
    const panel = await screen.findByTestId('audit-integrity');
    expect(panel).toHaveAttribute('data-valid', 'true');
    expect(panel.textContent).toMatch(/The chain is intact: 12 entries, each linked to the previous one and signed\./);
    const rows = await screen.findAllByTestId('audit-entry');
    expect(rows).toHaveLength(12);
    expect(rows[0].textContent).toMatch(/#12.*config\.set/);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'task');
    await waitFor(() => expect(screen.getAllByTestId('audit-entry').every((r) => /task\./.test(r.textContent ?? ''))).toBe(true));
    // Demo log: task.created, three task.transition, task.retry.scheduled and task.retry.auto.
    expect(screen.getAllByTestId('audit-entry')).toHaveLength(6);
  });

  it('says plainly when the chain is broken, and sends the filters to the API', async () => {
    const { adapter, fetchImpl } = fakeHttp({
      '/session': { authenticated: true }, '/audit/integrity': integrity({ valid: false, brokenAt: 2, reason: 'entry 2 does not match its hash' }),
      '/audit': (_i?: RequestInit, path?: string) => new Response(JSON.stringify(page(path?.includes('actor=autopilot') ? [entry(2, { actor: 'autopilot' })] : [entry(3), entry(2)])), { headers: { 'content-type': 'application/json' } }),
    });
    const user = userEvent.setup();
    renderApp(adapter, '/audit');
    const panel = await screen.findByTestId('audit-integrity');
    expect(panel).toHaveAttribute('data-valid', 'false');
    expect(panel.textContent).toMatch(/The chain is broken at entry 2\..*entry 2 does not match its hash/);
    await screen.findAllByTestId('audit-entry');
    await user.type(screen.getByRole('textbox', { name: 'Actor' }), 'autopilot');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.getAllByTestId('audit-entry')).toHaveLength(1));
    expect(fetchImpl.mock.calls.some(([u]) => String(u).includes('/audit?') && String(u).includes('actor=autopilot'))).toBe(true);
    await user.clear(screen.getByRole('textbox', { name: 'Actor' }));
    await user.type(screen.getByRole('textbox', { name: 'Actor' }), 'a b');
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});

describe('Decisions page', () => {
  it('lists decisions and memory with status and provenance; views and status filters work (demo data)', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/decisions');
    const all = await screen.findAllByTestId('knowledge-entry');
    expect(all).toHaveLength(5);
    // Most recently updated first: the lesson (1 h ago) comes before the plan decision.
    expect(all[0].dataset.kind).toBe('lesson');
    const decision = all.find((e) => e.dataset.kind === 'strategic-decision')!;
    expect(decision.textContent).toMatch(/Validate the business idea before any build: approved.*Verified.*Strategic decision.*Stated by a person.*apr-5e20a1.*run-sl-0007/);
    await user.click(screen.getByRole('button', { name: 'Decisions' }));
    expect(screen.getAllByTestId('knowledge-entry').map((e) => e.dataset.kind)).toEqual(['strategic-decision', 'product-decision']);
    await user.click(screen.getByRole('button', { name: 'Operational memory' }));
    expect(screen.getAllByTestId('knowledge-entry').every((e) => !/decision$/.test(e.dataset.kind ?? ''))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'All' }));
    await user.click(screen.getByRole('button', { name: /^Unverified/ }));
    await waitFor(() => expect(screen.getAllByTestId('knowledge-entry')).toHaveLength(1));
    expect(screen.getByTestId('knowledge-entry').textContent).toMatch(/Codex missions fail closed.*Unverified/);
  });
});

describe('Policies page', () => {
  it('shows the classes, the rules for unknown and destructive operations, and the operations (demo data)', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/policies');
    const classes = await screen.findByTestId('policy-classes');
    expect(within(classes).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByTestId('policy-rules').textContent).toMatch(/not listed is treated as Sensitive.*Destructive operations can never be pre-authorized.*ai\.invoke\.remote/);
    const table = screen.getByTestId('policy-operations');
    expect(within(table).getByText('git.push').closest('tr')?.textContent).toMatch(/External.*Needs a person/);
    expect(within(table).getByText('ai.invoke.remote').closest('tr')?.textContent).toMatch(/Pre-authorized/);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Class' }), 'DESTRUCTIVE');
    expect(within(screen.getByTestId('policy-operations')).getAllByRole('row').slice(1).every((r) => /Destructive/.test(r.textContent ?? ''))).toBe(true);
  });

  it('an older runtime without /policies shows an error, not invented rules', async () => {
    const { adapter } = fakeHttp({ '/session': { authenticated: true } });
    renderApp(adapter, '/policies');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('policy-operations')).toBeNull();
  });
});

describe('task descriptions are visible where tasks are listed and opened', () => {
  it('list rows and the ticket drawer show the description first (demo data)', async () => {
    const user = userEvent.setup();
    renderApp(new DemoRuntimeAdapter(), '/tasks');
    const rows = await screen.findAllByTestId('row-description');
    expect(rows.length).toBeGreaterThan(0);
    const row = rows[0].closest('button')!;
    await user.click(row);
    const desc = await screen.findByTestId('task-description');
    expect(desc.textContent).toContain(rows[0].textContent ?? '');
    // The description comes before the runtime detail (run, blockers, history).
    const insight = await screen.findByTestId('task-insight');
    expect(desc.compareDocumentPosition(insight) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('Kanban cards show the description', async () => {
    renderApp(new DemoRuntimeAdapter(), '/tasks?view=kanban');
    expect((await screen.findAllByTestId('card-description')).length).toBeGreaterThan(0);
  });
});
