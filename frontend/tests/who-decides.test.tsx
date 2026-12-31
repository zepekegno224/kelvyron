// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Every page says who took a decision: the agents under a mandate, or the person. Seen live: with
// everything decided by the agents, the run page said "Decided by a person", the Decisions page
// "an unknown source", the approval only the name of the person who gave the mandate.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LANGUAGE_STORAGE_KEY, setLanguageForTests } from '../src/i18n';
import { runtimeText } from '../src/i18n/runtime';
import { mapApproval, mapKnowledge } from '../src/services/api/mappers';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import type { Approval, WorkflowRun } from '../src/types/domain';
import { nextSteps } from '../src/utils/brief';
import { renderApp } from './helpers';

afterEach(() => { cleanup(); window.localStorage.clear(); setLanguageForTests('en'); });

const RUN_ID = 'run-sd-0142';
const GATE = 'implementation-plan-approval';
const MANDATE = { approvalId: 'apr-m', status: 'ACTIVE' as const, until: null, by: 'owner', grantedAt: null };
const decided = (extra: object): Approval => mapApproval({
  id: 'apr-gate-1', status: 'CONSUMED', action: 'decision.approve', class: 'SENSITIVE', target: `gate:${RUN_ID}:${GATE}`, environment: 'local',
  scope: 'Approval of the plan', requestedBy: 'autopilot', requestedAt: '2026-12-31T07:00:00Z', integrity: 'VALID', decidedBy: 'owner', ...extra,
});

/** The demo run with its decision step completed (or not) and the given approval. */
function adapterWith(approvals: Approval[], run: Partial<WorkflowRun> = {}, status: 'COMPLETED' | 'BLOCKED' = 'COMPLETED') {
  const adapter = new DemoRuntimeAdapter();
  const runs = adapter.listWorkflowRuns;
  adapter.listWorkflowRuns = async () => (await runs()).map((r) => (r.id !== RUN_ID ? r
    : { ...r, ...run, stages: r.stages.map((s) => (s.gate ? { ...s, gate: GATE, status } : s)) }));
  adapter.listApprovals = async () => approvals;
  return adapter;
}

describe('run page', () => {
  const page = async (adapter: DemoRuntimeAdapter) => {
    renderApp(adapter, `/workflows/${RUN_ID}`);
    return screen.findByTestId('workflow-detail');
  };

  it('a step the agents decided is never shown as decided by a person, even once the mandate is over', async () => {
    const el = await page(adapterWith([decided({ decidedByAgents: true })], { autonomy: { ...MANDATE, status: 'EXPIRED' } }));
    expect(await within(el).findByText('Decided by the agents')).toBeInTheDocument();
    expect(within(el).getAllByText('decision of the agents').length).toBeGreaterThan(1);
    for (const wrong of ['Decided by a person', 'human decision', 'Human approval gate']) expect(within(el).queryByText(wrong)).toBeNull();
  });

  it('a step the person decided says so, also under a mandate', async () => {
    const el = await page(adapterWith([decided({})], { autonomy: MANDATE }));
    expect(await within(el).findByText('Decided by a person')).toBeInTheDocument();
    expect(within(el).queryByText('decision of the agents')).toBeNull();
  });

  it('an old step whose approval is no longer listed: the record of the agents says who decided', async () => {
    const entry = (role: 'critic' | 'person', verdict: 'agree' | null) => ({ at: null, role, agent: null, provider: null, verdict, summary: 's', issues: [] });
    const kept = (extra: object, entries = [entry('critic', 'agree')]) => ({ autonomy: { ...MANDATE, status: 'EXPIRED' as const }, deliberation: { [GATE]: { revisions: 0, critiques: 1, escalated: false, revisionPending: false, entries, ...extra } } });
    expect(within(await page(adapterWith([], kept({})))).getByText('Decided by the agents')).toBeInTheDocument();
    for (const run of [kept({ escalated: true }), kept({}, [entry('critic', 'agree'), entry('person', null)]), {}]) {
      cleanup();
      expect(within(await page(adapterWith([], run))).getByText('Decided by a person')).toBeInTheDocument();
    }
  });

  it('a step not decided yet says who will decide it', async () => {
    const agents = await page(adapterWith([], { autonomy: MANDATE }, 'BLOCKED'));
    expect(within(agents).getByText('The agents decide')).toBeInTheDocument();
    cleanup();
    const person = await page(adapterWith([], {}, 'BLOCKED'));
    expect(within(person).getByText('A person decides')).toBeInTheDocument();
  });
});

it('the next steps of a run do not announce a human decision the agents will take', async () => {
  const run = (await adapterWith([], { currentStage: null, status: 'RUNNING' }, 'BLOCKED').listWorkflowRuns()).find((r) => r.id === RUN_ID)!;
  const gateLine = (r: WorkflowRun) => nextSteps({ ...r, stages: r.stages.filter((s) => s.gate) })[0];
  expect(gateLine({ ...run, autonomy: MANDATE })).toMatch(/will be decided by the agents; you are asked only when they do not agree\.$/);
  expect(gateLine({ ...run, autonomy: null })).toMatch(/will need a human decision/);
});

describe('Decisions page', () => {
  const open = async (source: string) => {
    const adapter = new DemoRuntimeAdapter();
    const base = await adapter.pageKnowledge({ limit: 50 });
    adapter.pageKnowledge = async () => ({ ...base, items: [mapKnowledge({ id: 'kn-1', kind: 'strategic-decision', statement: 'Approval of the plan and its tasks: approved by the agents', status: 'UNVERIFIED', source, by: 'owner', version: 1, history: [] })] });
    renderApp(adapter, '/decisions');
    return screen.findByTestId('knowledge-entry');
  };

  it('a decision of the agents names them and the mandate', async () => {
    const entry = await open('agents');
    expect(entry).toHaveTextContent("Decision of the agents, on owner's mandate");
    expect(entry).not.toHaveTextContent('unknown source');
  });

  it('is in French, and a person stays a person', async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'fr');
    const entry = await open('agents');
    for (const t of ['Approbation du plan et de ses tâches : approuvé par les agents', 'Décision stratégique', 'Décision des agents, sur mandat de owner']) expect(entry).toHaveTextContent(t);
    cleanup();
    expect(await open('human')).toHaveTextContent('Énoncé par une personne (owner)');
  });
});

it('a text that only looks like a decision of the runtime stays as written', () => {
  setLanguageForTests('fr');
  expect(runtimeText('Ship the export: approved')).toBe('Ship the export: approved');
  expect(runtimeText('Objective satisfied: Approval of the plan (for: ship)')).toBe('Objectif atteint : Approbation du plan (pour : ship)');
});

describe('approval detail', () => {
  const open = async (extra: object) => {
    const adapter = new DemoRuntimeAdapter();
    const base = await adapter.pageApprovals({ limit: 50 });
    adapter.pageApprovals = async () => ({ ...base, items: [decided(extra)] });
    renderApp(adapter, '/approvals?id=apr-gate-1');
    return screen.findByRole('dialog');
  };

  it('says that the agents decided, and on whose mandate; a person is named alone', async () => {
    expect(await open({ decidedByAgents: true })).toHaveTextContent("The agents, on owner's mandate");
    cleanup();
    expect(await open({})).not.toHaveTextContent('mandate');
  });
});

describe('objective page', () => {
  it('a finished task without a document shows what it did, not "nothing was written"', async () => {
    const adapter = new DemoRuntimeAdapter();
    const task = adapter.getTask;
    adapter.getTask = async (id: string) => ({ ...(await task(id)), deliverables: [], resultSummary: 'Added the filter; 725 tests pass.' });
    renderApp(adapter, '/objectives/run-od-0003');
    const work = (await screen.findAllByTestId('work-task'))[0];
    await userEvent.setup().click(within(work).getByText('Result'));
    expect(await within(work).findByTestId('objective-result-summary')).toHaveTextContent('Added the filter; 725 tests pass.');
    expect(work).not.toHaveTextContent('Nothing was written down');
  });
});
