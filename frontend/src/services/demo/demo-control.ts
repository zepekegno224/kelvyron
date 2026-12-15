// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// DEMONSTRATION DATA for the control center. Not produced by a KELVYRON Runtime.
// Workflow definitions, mission logs and the deliverables index are read models the runtime API
// does not serve yet; these values only illustrate the proposed shapes (src/types/control.ts).
import type { DeliverableContent, DeliverableRecord, ExecutionLogLine, WorkflowDefinition } from '../../types/control';
import type { WorkflowRun } from '../../types/domain';
import { demoArchiveTasks, demoDeliverables, demoMissions, demoTasks, demoWorkflowRuns } from './demo-data';

const BASE = Date.now();
const at = (minutesAgo: number) => new Date(BASE - minutesAgo * 60_000).toISOString();

const PURPOSES: Record<string, string> = {
  discover: 'Read the codebase and list stack, conventions and risks.',
  plan: 'Write the implementation plan: files to change, tests, rollback.',
  'plan-approval': 'A person approves the plan before any file is changed.',
  implement: 'Apply the planned changes inside the sandbox.',
  verify: 'Run the acceptance tests and record the evidence.',
  review: 'Review the change against the plan and the acceptance criteria.',
  idea: 'Describe the idea in one page.',
  problem: 'State the customer problem and who has it.',
  'gate-idea': 'A person decides whether the idea moves to market research.',
  discovery: 'Size the market and identify customer segments, in parallel.',
  consolidate: 'Merge both reviews into one decision record.',
  draft: 'Draft the refreshed pages.',
};

const OUTPUTS: Record<string, string[]> = {
  discover: ['discovery report'], plan: ['implementation plan'], implement: ['code changes', 'unit tests'], verify: ['test report'],
  review: ['review notes'], idea: ['idea brief'], problem: ['problem statement'], discovery: ['market sizing', 'customer segments'],
  consolidate: ['decision record'], draft: ['page drafts'],
};

const DESCRIPTIONS: Record<string, string> = {
  'software-delivery': 'From discovery to reviewed change, with a human approval of the plan before implementation.',
  'startup-launch': 'From idea to validated market, with a human decision gate before research starts.',
  'cross-provider-review': 'One provider implements, a different provider reviews, the tech lead consolidates.',
  'docs-refresh': 'Refresh documentation pages in one pass.',
};

function definitionFrom(run: WorkflowRun): WorkflowDefinition {
  return {
    id: run.workflowId, name: run.name, version: '1.0 (demo)', description: DESCRIPTIONS[run.workflowId] ?? '',
    source: `company/workflows/${run.workflowId}.yaml (demo)`,
    stages: run.stages.map((s) => ({
      key: s.key, title: s.title, kind: s.kind, dependsOn: s.dependsOn, gate: s.gate ?? null, roles: s.agents,
      expectedOutputs: OUTPUTS[s.key] ?? [], purpose: PURPOSES[s.key] ?? null,
    })),
  };
}

const seenDefs = new Map<string, WorkflowDefinition>();
for (const run of demoWorkflowRuns) if (!seenDefs.has(run.workflowId)) seenDefs.set(run.workflowId, definitionFrom(run));
seenDefs.set('docs-refresh', { id: 'docs-refresh', name: 'Documentation refresh', version: '1.0 (demo)', description: DESCRIPTIONS['docs-refresh'], source: 'company/workflows/docs-refresh.yaml (demo)', stages: [{ key: 'draft', title: 'Draft', kind: 'SEQUENTIAL', dependsOn: [], gate: null, roles: ['content-writer'], expectedOutputs: OUTPUTS.draft, purpose: PURPOSES.draft }] });
export const demoWorkflowDefinitions = seenDefs;

const line = (seq: number, ago: number, stream: ExecutionLogLine['stream'], text: string, level: ExecutionLogLine['level'] = 'info'): ExecutionLogLine =>
  ({ seq, at: at(ago), stream, level, text });

export const demoExecutionLogs: Record<string, ExecutionLogLine[]> = {
  'msn-sd-impl-1': [
    line(1, 38, 'system', 'mission msn-sd-impl-1 started: provider claude-code, agent senior-engineer, sandbox ready'),
    line(2, 37, 'stdout', 'Reading implementation plan v2 (dlv-plan-2)'),
    line(3, 35, 'stdout', 'Editing src/export/invoices.ts'),
    line(4, 31, 'stdout', 'Editing src/export/csv.ts'),
    line(5, 27, 'stdout', 'Adding tests/export/invoices.test.ts'),
    line(6, 20, 'stdout', 'Running npm test -- export: 14 passed'),
    line(7, 6, 'system', 'approval requested: git.push origin/feature/invoice-export (apr-7f3c21)', 'warning'),
    line(8, 3, 'system', 'approval requested: fs.delete billing-api/legacy/export_v1/ (apr-c4d811)', 'warning'),
    line(9, 2, 'stdout', 'Waiting for approvals before pushing. <b>Markup in output is shown as text.</b>'),
  ],
  'msn-cr-review-1': [
    line(1, 66, 'system', 'mission msn-cr-review-1 started: provider codex, agent qa-engineer'),
    line(2, 66, 'stderr', 'sandbox: nested sandbox could not be created (namespace denied)', 'error'),
    line(3, 65, 'system', 'mission failed closed: codex nested sandbox unavailable. No file was changed.', 'error'),
  ],
  'msn-sd-plan-1': [
    line(1, 198, 'system', 'mission msn-sd-plan-1 started: provider claude-code, agent tech-lead'),
    line(2, 190, 'stdout', 'Reading discovery report v1 (dlv-discovery-1)'),
    line(3, 170, 'stdout', 'Drafted plan v1: 4 files, test strategy defined'),
    line(4, 160, 'stdout', 'Revised plan v2 after validation: rollback step added'),
    line(5, 150, 'system', 'mission completed: deliverable dlv-plan-2 validated'),
  ],
};

const allTasks = [...demoTasks, ...demoArchiveTasks];
const taskById = new Map(allTasks.map((t) => [t.id, t]));
const runById = new Map(demoWorkflowRuns.map((r) => [r.id, r]));
const missionFor = (taskId: string) => demoMissions.find((m) => m.taskId === taskId)?.id ?? null;
const stageFor = (runId: string | null, taskId: string) => (runId ? runById.get(runId)?.stages.find((s) => s.taskIds.includes(taskId))?.key ?? null : null);

const VERSION_NOTES: Record<string, string[]> = {
  'dlv-plan-2': ['First plan: 4 files, tests listed.', 'Rollback step added after validation.'],
  'dlv-discovery-1': ['Stack, conventions and risks.'],
  'dlv-idea-1': ['One page idea brief, not validated yet.'],
};

const live: DeliverableRecord[] = demoDeliverables.map((d) => {
  const t = taskById.get(d.taskId);
  const n = d.version ?? 1;
  return {
    id: d.id, name: d.name, kind: 'document', status: d.status, latestVersion: d.version, taskId: d.taskId, taskTitle: t?.title ?? null,
    workflowRunId: t?.workflowRunId ?? null, stageKey: stageFor(t?.workflowRunId ?? null, d.taskId), projectId: t?.projectId ?? null,
    producedBy: d.producedBy, missionId: missionFor(d.taskId), createdAt: d.createdAt, updatedAt: d.createdAt,
    versions: Array.from({ length: n }, (_, i) => ({
      version: n - i, status: i === 0 ? d.status : 'SUPERSEDED', createdAt: d.createdAt ? new Date(Date.parse(d.createdAt) - i * 20 * 60_000).toISOString() : null,
      producedBy: d.producedBy, missionId: missionFor(d.taskId), summary: VERSION_NOTES[d.id]?.[n - i - 1] ?? null, contentType: 'text/markdown', sizeBytes: 1800 + i * 300, sha256: null, exports: [],
    })),
  };
});

// Older deliverables from the archive tasks, so the index has more than one page in demo mode.
const archive: DeliverableRecord[] = demoArchiveTasks.filter((t) => t.status === 'COMPLETED').slice(0, 90).map((t, i) => ({
  id: `dlv-arc-${String(i).padStart(3, '0')}`, name: `${t.title} notes`, kind: 'document', status: 'VALIDATED', latestVersion: 1, taskId: t.id, taskTitle: t.title,
  workflowRunId: null, stageKey: null, projectId: t.projectId, producedBy: t.assignedAgent, missionId: null, createdAt: t.updatedAt, updatedAt: t.updatedAt,
  versions: [{ version: 1, status: 'VALIDATED', createdAt: t.updatedAt, producedBy: t.assignedAgent, missionId: null, summary: null, contentType: 'text/plain', sizeBytes: 640, sha256: null, exports: [] }],
}));

export const demoDeliverableIndex: DeliverableRecord[] = [...live, ...archive];

const CONTENT: Record<string, string> = {
  'dlv-plan-2@2': '# Implementation plan v2\n\nFiles to change:\n- src/export/invoices.ts\n- src/export/csv.ts\n- tests/export/invoices.test.ts\n\nTest strategy: unit tests for the CSV writer, one integration test for the endpoint.\nRollback: revert the feature branch; the legacy export stays until verify passes.',
  'dlv-plan-2@1': '# Implementation plan v1\n\nFiles to change:\n- src/export/invoices.ts\n- src/export/csv.ts\n\nTest strategy: unit tests for the CSV writer.',
  'dlv-discovery-1@1': '# Discovery report\n\nStack: Node 22, TypeScript, Fastify, SQLite.\nRisks: the legacy export module has no tests. <script>alert(1)</script> appears here only as text.',
  'dlv-idea-1@1': '# Idea brief\n\nA scheduling assistant for small B2B service teams. Evidence level: hypothesis.',
  'dlv-od-plan@1': '# Plan\n\nGoal: a 3 to 5 page market study for a gym booking app in Abidjan, ending with a go or no-go.\n\n1. Market size: how many people pay for a gym, and how much per month (growth-manager).\n2. Competitors: five gyms or booking apps, offer and prices (business-developer).\n3. Segments: three customer segments with willingness to pay (product-owner).\n4. Recommendation: combine the findings, go or no-go with reasons (ceo).\n\nAssumptions: public sources only, no paid survey. Open question: include Grand-Bassam?',
  'dlv-od-breakdown@1': '# Task breakdown\n\n- market-size (research, growth-manager): market size with sources.\n- competitors (research, business-developer): five competitors in one table.\n- segments (analysis, product-owner), after market-size: three segments.\n- recommendation (document, ceo), after competitors and segments: the study and the go or no-go.',
  'dlv-od-market@1': '# Market size\n\nAbidjan: about 6.3 million inhabitants (2021 census, INS).\nServiceable market: 18 to 45 year olds in the five central communes, about 1.1 million (assumption: INS age pyramid).\nObtainable in year one: 2 500 paying users at 15 000 CFA francs per month (assumption, to verify with the competitor prices).',
};

export function demoContent(d: DeliverableRecord, version: number): DeliverableContent {
  const v = d.versions.find((x) => x.version === version);
  return {
    deliverableId: d.id, version, contentType: v?.contentType ?? 'text/plain',
    text: CONTENT[`${d.id}@${version}`] ?? `${d.name}, version ${version}.\n\nDemonstration content: the archive keeps only the summary of this deliverable.`,
    truncated: false,
  };
}
