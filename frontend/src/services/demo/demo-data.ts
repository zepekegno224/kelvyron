// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// DEMONSTRATION DATA. Not produced by a KELVYRON Runtime.
// Shapes follow schemas/*.schema.json; agent ids, workflow ids, provider ids and security
// capability names mirror the real runtime. Values (counts, times, outcomes) are illustrative.
import type { UsageGroup, ProviderSettings, ProjectSettings, AttentionWorkItem, AuditEntry, AuditIntegrity, KnowledgeEntry, PolicySet, ApprovalClass,
  ActivityEvent, Agent, Approval, CriterionStatusValue, Deliverable, Mission, Project, Provider, RuntimeStatus, SecurityReport, Task, TaskComment, TaskStatus, WorkflowRun,
} from '../../types/domain';

// Times are relative to page load so the demo always reads as recent activity.
const BASE = Date.now();
const at = (minutesAgo: number) => new Date(BASE - minutesAgo * 60_000).toISOString();
const inMinutes = (m: number) => new Date(BASE + m * 60_000).toISOString();
/** Due date as an ISO 8601 calendar date, relative to page load. */
const dueInDays = (d: number) => new Date(BASE + d * 86_400_000).toISOString().slice(0, 10);

export const demoRuntimeStatus: RuntimeStatus = {
  version: '0.1.0',
  available: true,
  storage: 'sqlite',
  interactionModel: 'CLI_FIRST',
  language: null,
  capabilities: { events: false, approvalDecisions: false, missions: false, webAuth: false, agentQuestions: false, usage: true, providerConfig: false, projectSettings: false, taskRuns: false, workflowRuns: false, executionCancel: false, deliverableExport: false, deliverableApproval: false, taskReview: false, securitySelfTest: false },
  warnings: [
    'Codex missions fail closed on this host: nested sandbox blocked (see the Security page).',
    'Separate system identity for the approval service is not configured.',
  ],
  checkedAt: at(1),
};

// The demo shows every project at once: none is the one a server serves, none is chosen.
const DEMO_PROJECTS: Omit<Project, 'served' | 'current' | 'waiting'>[] = [
  { id: 'billing-api', name: 'Billing API', root: '~/workspaces/billing-api', mode: 'PROJECT_MODE', type: 'SOFTWARE_PROJECT', classificationConfidence: 0.92, status: 'ACTIVE', objective: 'Ship invoice export endpoint', activeWorkflowRun: 'run-sd-0142', lastActivityAt: at(4) },
  { id: 'launch-lab', name: 'Launch Lab', root: '~/workspaces/launch-lab', mode: 'STARTUP_MODE', type: 'STARTUP_PROJECT', classificationConfidence: 0.81, status: 'ACTIVE', objective: 'Validate a B2B scheduling idea', activeWorkflowRun: 'run-sl-0007', lastActivityAt: at(22) },
  { id: 'ops-handbook', name: 'Ops Handbook', root: '~/workspaces/ops-handbook', mode: 'GENERIC_MODE', type: 'DOCUMENTATION_PROJECT', classificationConfidence: 0.88, status: 'IDLE', objective: null, activeWorkflowRun: null, lastActivityAt: at(60 * 26) },
  { id: 'edge-infra', name: 'Edge Infra', root: '~/workspaces/edge-infra', mode: 'PROJECT_MODE', type: 'INFRASTRUCTURE_PROJECT', classificationConfidence: 0.74, status: 'ACTIVE', objective: 'Review network policy changes', activeWorkflowRun: 'run-cr-0031', lastActivityAt: at(48) },
  { id: 'web-shop', name: 'Web Shop', root: '~/workspaces/web-shop', mode: 'CUSTOM_MODE', type: 'MIXED_PROJECT', classificationConfidence: 0.55, status: 'IDLE', objective: null, activeWorkflowRun: null, lastActivityAt: at(60 * 24 * 6) },
  { id: 'scratch', name: 'Scratch', root: '~/workspaces/scratch', mode: 'GENERIC_MODE', type: 'EMPTY_WORKSPACE', classificationConfidence: null, status: 'IDLE', objective: null, activeWorkflowRun: null, lastActivityAt: null },
];
export const demoProjects: Project[] = DEMO_PROJECTS.map((p) => ({ ...p, served: false, current: false, waiting: null }));

// What each demo task is asked to do (its description), as a breakdown step would write it.
const OBJECTIVES: Record<string, string> = {
  'task-sd-discover': 'Map the billing-api modules, the invoice model and the existing export code, and list what an export endpoint can reuse.',
  'task-sd-plan': 'Decide how invoices are exported (format, filters, pagination, permissions) and split the work into steps with acceptance criteria.',
  'task-sd-implement': 'Add GET /invoices/export returning CSV for a date range, reusing the invoice repository; only users with the billing role may call it.',
  'task-sd-verify': 'Run the test suite and add tests for the export: empty range, 10 000 invoices, a user without the billing role.',
  'task-sd-review': 'Review the export changes for correctness, security (data exposure, injection in CSV) and consistency with the plan.',
  'task-sl-idea': 'State the startup idea in five sentences: who it serves, the problem, the solution, how it earns money and why now.',
  'task-sl-problem': 'Describe the customer problem with evidence: who has it, how often, what it costs them and how they solve it today.',
  'task-sl-gate-idea': 'A person decides whether the idea is worth researching further, based on the idea and problem statements.',
  'task-sl-market': 'Estimate the total, serviceable and obtainable market with sources and state every assumption.',
  'task-sl-customers': 'List three customer segments with their needs, willingness to pay and how to reach them.',
  'task-cr-implement': 'Update the egress allowlist so the research agent can reach the two approved documentation hosts, and nothing else.',
  'task-cr-review': 'A second provider reviews the policy change independently and confirms no other host became reachable.',
  'task-cr-consolidate': 'Merge the implementer and reviewer findings into one verdict with the open issues.',
  'task-ops-index': 'Rebuild the handbook index so every page appears once, grouped by team, with broken links listed.',
  'task-ops-runbook': 'Draft the incident runbook: detection, first five minutes, escalation contacts by role, and the post-incident review.',
};

function task(p: Partial<Task> & Pick<Task, 'id' | 'title' | 'projectId' | 'status' | 'type'>): Task {
  return {
    objective: OBJECTIVES[p.id] ?? p.title, mode: 'PROJECT_MODE', priority: 50, assignedAgent: null, provider: null, dependencies: [],
    expectedOutputs: [], acceptanceCriteria: [], workflowRunId: null, attempts: 0, history: [], createdAt: at(300), updatedAt: at(10),
    ...p,
  };
}
const hist = (...steps: [TaskStatus | null, TaskStatus, string, number, string?][]) =>
  steps.map(([from, to, by, ago, reason]) => ({ from, to, by, at: at(ago), reason }));

export const demoTasks: Task[] = [
  task({ id: 'task-sd-discover', title: 'Discover billing-api codebase', type: 'discovery', projectId: 'billing-api', status: 'COMPLETED', priority: 70, assignedAgent: 'tech-lead', provider: 'claude-code', workflowRunId: 'run-sd-0142', expectedOutputs: ['discovery report'], acceptanceCriteria: ['stack identified', 'risks listed'], attempts: 1, history: hist([null, 'READY', 'orchestrator', 240], ['READY', 'RUNNING', 'orchestrator', 235], ['RUNNING', 'COMPLETED', 'tech-lead', 200]) }),
  task({ id: 'task-sd-plan', title: 'Plan invoice export implementation', type: 'planning', projectId: 'billing-api', status: 'COMPLETED', priority: 70, assignedAgent: 'tech-lead', provider: 'claude-code', workflowRunId: 'run-sd-0142', dependencies: ['task-sd-discover'], expectedOutputs: ['implementation plan'], acceptanceCriteria: ['files to change listed', 'test strategy defined'], attempts: 1, history: hist([null, 'READY', 'orchestrator', 200], ['READY', 'RUNNING', 'orchestrator', 198], ['RUNNING', 'COMPLETED', 'tech-lead', 150]) }),
  task({ id: 'task-sd-implement', dueAt: inMinutes(60 * 30), title: 'Implement invoice export endpoint', type: 'implementation', projectId: 'billing-api', status: 'RUNNING', priority: 80, assignedAgent: 'senior-engineer', provider: 'claude-code', workflowRunId: 'run-sd-0142', dependencies: ['task-sd-plan'], expectedOutputs: ['code changes', 'unit tests'], acceptanceCriteria: ['tests pass', 'no lint errors', 'changes limited to src/export'], attempts: 1, history: hist([null, 'BLOCKED', 'orchestrator', 150, 'waiting for plan approval'], ['BLOCKED', 'READY', 'orchestrator', 40, 'approval granted'], ['READY', 'RUNNING', 'orchestrator', 38]) }),
  task({ id: 'task-sd-verify', dueAt: dueInDays(3), title: 'Verify invoice export', type: 'verification', projectId: 'billing-api', status: 'BLOCKED', blockedReason: 'dependencies', priority: 70, assignedAgent: 'qa-engineer', workflowRunId: 'run-sd-0142', dependencies: ['task-sd-implement'], expectedOutputs: ['test report'], acceptanceCriteria: ['all acceptance tests pass'] }),
  task({ id: 'task-sd-review', title: 'Review invoice export changes', type: 'review', projectId: 'billing-api', status: 'BLOCKED', blockedReason: 'dependencies', priority: 60, assignedAgent: 'tech-lead', workflowRunId: 'run-sd-0142', dependencies: ['task-sd-verify'], expectedOutputs: ['review notes'] }),
  task({ id: 'task-sl-idea', title: 'Describe the startup idea', type: 'business', mode: 'STARTUP_MODE', projectId: 'launch-lab', status: 'COMPLETED', assignedAgent: 'ceo', provider: 'ollama', workflowRunId: 'run-sl-0007', expectedOutputs: ['idea brief'], attempts: 1 }),
  task({ id: 'task-sl-problem', title: 'Define the customer problem', type: 'business', mode: 'STARTUP_MODE', projectId: 'launch-lab', status: 'COMPLETED', assignedAgent: 'product-owner', provider: 'ollama', workflowRunId: 'run-sl-0007', dependencies: ['task-sl-idea'], attempts: 1 }),
  task({ id: 'task-sl-gate-idea', dueAt: dueInDays(-1), title: 'Business idea validation gate', type: 'gate', mode: 'STARTUP_MODE', projectId: 'launch-lab', status: 'REVIEW', priority: 90, workflowRunId: 'run-sl-0007', dependencies: ['task-sl-problem'], acceptanceCriteria: ['human decision recorded'] }),
  task({ id: 'task-sl-market', title: 'Size the target market', type: 'research', mode: 'STARTUP_MODE', projectId: 'launch-lab', status: 'DRAFT', assignedAgent: 'growth-manager', workflowRunId: 'run-sl-0007', dependencies: ['task-sl-gate-idea'] }),
  task({ id: 'task-sl-customers', title: 'Identify customer segments', type: 'research', mode: 'STARTUP_MODE', projectId: 'launch-lab', status: 'DRAFT', assignedAgent: 'product-owner', workflowRunId: 'run-sl-0007', dependencies: ['task-sl-gate-idea'] }),
  task({ id: 'task-cr-implement', title: 'Apply egress policy update', type: 'implementation', projectId: 'edge-infra', status: 'COMPLETED', assignedAgent: 'senior-engineer', provider: 'claude-code', workflowRunId: 'run-cr-0031', attempts: 1 }),
  task({ id: 'task-cr-review', dueAt: inMinutes(-90), title: 'Independent review of policy update', type: 'review', projectId: 'edge-infra', status: 'FAILED', priority: 75, assignedAgent: 'qa-engineer', provider: 'codex', workflowRunId: 'run-cr-0031', dependencies: ['task-cr-implement'], attempts: 1, history: hist([null, 'READY', 'orchestrator', 70], ['READY', 'RUNNING', 'orchestrator', 66], ['RUNNING', 'FAILED', 'orchestrator', 65, 'codex mission failed closed: nested sandbox unavailable']) }),
  task({ id: 'task-cr-consolidate', title: 'Consolidate review findings', type: 'review', projectId: 'edge-infra', status: 'BLOCKED', blockedReason: 'awaiting approval apr-3a1f90 (git.merge.worktree on edge-infra/main)', interventionApprovalId: 'apr-3a1f90', assignedAgent: 'tech-lead', workflowRunId: 'run-cr-0031', dependencies: ['task-cr-implement', 'task-cr-review'] }),
  task({ id: 'task-ops-index', title: 'Rebuild handbook index', type: 'documentation', mode: 'GENERIC_MODE', projectId: 'ops-handbook', status: 'CANCELLED', assignedAgent: 'content-writer', createdAt: at(60 * 30), updatedAt: at(60 * 26) }),
  task({ id: 'task-ops-runbook', title: 'Draft incident runbook', type: 'documentation', mode: 'GENERIC_MODE', projectId: 'ops-handbook', status: 'BLOCKED', blockedReason: 'dependencies', priority: 40, assignedAgent: 'operations-manager', expectedOutputs: ['runbook draft'], dependencies: ['task-ops-index-v0'] }),
];

// One objective delivered end to end (workflow objective-delivery): the six fixed steps, then the
// tasks created from the approved breakdown (work:*), then the final human acceptance.
export const DEMO_OBJECTIVE = 'Write a market study for a gym booking app in Abidjan: market size, five competitors with their prices, three customer segments and a go or no-go recommendation, sources cited.';
const OD = 'run-od-0003';
const odStep = (id: string, title: string, type: string, status: TaskStatus, ago: number, extra: Partial<Task> = {}) => task({ id, title, type, status, projectId: 'launch-lab', workflowRunId: OD, createdAt: at(ago), updatedAt: at(Math.max(1, ago - 10)), ...extra });
demoTasks.push(
  odStep('task-od-clarify', 'Clarify objective, scope and constraints', 'analysis', 'COMPLETED', 120, { assignedAgent: 'project-manager', objective: 'Restate the objective, list the scope, constraints and open questions.' }),
  odStep('task-od-plan', 'Decompose the objective into a task plan', 'planning', 'COMPLETED', 110, { assignedAgent: 'project-manager', dependencies: ['task-od-clarify'], objective: 'Write the plan: the steps, who does each, what each produces and how it is checked.' }),
  odStep('task-od-plan-approval', 'Approval of the plan', 'gate', 'COMPLETED', 100, { dependencies: ['task-od-plan'], objective: 'A person approves the plan before it is broken down into tasks.' }),
  odStep('task-od-breakdown', 'Break the approved plan into executable tasks', 'breakdown', 'COMPLETED', 90, { assignedAgent: 'project-manager', dependencies: ['task-od-plan-approval'], objective: 'Turn the approved plan into at most 12 tasks with descriptions, acceptance criteria and dependencies.' }),
  odStep('task-od-breakdown-approval', 'Human approval of the task list', 'gate', 'COMPLETED', 80, { dependencies: ['task-od-breakdown'], objective: 'A person approves the list of tasks that will be created.' }),
  odStep('task-od-create', 'Create the approved tasks', 'materialize', 'COMPLETED', 70, { dependencies: ['task-od-breakdown-approval'], objective: 'Create the approved tasks and the final acceptance step.' }),
  odStep('task-od-w-market', 'Estimate the market size', 'research', 'COMPLETED', 65, { assignedAgent: 'growth-manager', dependencies: ['task-od-create'], objective: 'Estimate how many people in Abidjan pay for a gym and how much they spend per month, with sources and stated assumptions.', acceptanceCriteria: ['Total, serviceable and obtainable market with figures', 'Every figure has a source or a stated assumption'], expectedOutputs: ['market size note'] }),
  odStep('task-od-w-competitors', 'Compare five competitors', 'research', 'RUNNING', 40, { assignedAgent: 'business-developer', dependencies: ['task-od-create'], objective: 'Find five gyms or booking apps in Abidjan and compare their offer, prices and booking options in one table.', acceptanceCriteria: ['Five competitors in one table', 'Prices in CFA francs with the date seen'], expectedOutputs: ['competitor table'] }),
  odStep('task-od-w-segments', 'Describe three customer segments', 'analysis', 'RUNNING', 30, { assignedAgent: 'product-owner', dependencies: ['task-od-w-market'], objective: 'Describe three customer segments: who they are, what they need, what they would pay and how to reach them.', acceptanceCriteria: ['Three segments', 'Willingness to pay for each'], expectedOutputs: ['segments note'] }),
  odStep('task-od-w-reco', 'Write the go or no-go recommendation', 'document', 'BLOCKED', 20, { assignedAgent: 'ceo', blockedReason: 'dependencies', dependencies: ['task-od-w-competitors', 'task-od-w-segments'], objective: 'Combine the market, competitor and segment findings into a 3 to 5 page study ending with a go or no-go recommendation and its reasons.', acceptanceCriteria: ['3 to 5 pages', 'A clear go or no-go with reasons', 'Sources listed'], expectedOutputs: ['market study'] }),
  odStep('task-od-acceptance', 'Acceptance of the delivered work', 'gate', 'BLOCKED', 20, { blockedReason: 'dependencies', dependencies: ['task-od-w-reco'], objective: 'A person accepts the delivered study, or sends it back.' }),
);

export const demoWorkflowRuns: WorkflowRun[] = [
  {
    id: 'run-sd-0142', workflowId: 'software-delivery', name: 'Software delivery', projectId: 'billing-api', status: 'RUNNING', progress: 0.5, currentStage: 'implement',
    stages: [
      { key: 'discover', title: 'Discover', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-sd-discover'], agents: ['tech-lead'], dependsOn: [] },
      { key: 'plan', title: 'Plan', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-sd-plan'], agents: ['tech-lead'], dependsOn: ['discover'] },
      { key: 'plan-approval', title: 'Plan approval gate', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: [], agents: [], dependsOn: ['plan'], gate: 'implementation-plan-approval' },
      { key: 'implement', title: 'Implement', kind: 'SEQUENTIAL', status: 'RUNNING', taskIds: ['task-sd-implement'], agents: ['senior-engineer'], dependsOn: ['plan-approval'] },
      { key: 'verify', title: 'Verify', kind: 'SEQUENTIAL', status: 'BLOCKED', taskIds: ['task-sd-verify'], agents: ['qa-engineer'], dependsOn: ['implement'] },
      { key: 'review', title: 'Review', kind: 'SEQUENTIAL', status: 'BLOCKED', taskIds: ['task-sd-review'], agents: ['tech-lead'], dependsOn: ['verify'] },
    ],
    validation: [
      { rule: 'plan lists files to change', status: 'PASS' },
      { rule: 'tests pass', status: 'UNKNOWN', detail: 'not run yet' },
    ],
    blockers: [], startedAt: at(240), updatedAt: at(4),
    chain: { active: true, startedAt: at(6), trigger: 'autopilot' },
    autopilot: { enabled: true, by: 'human', since: at(240), budgetUsd: 5, pausedReason: null, pausedAt: null, spentUsd: 1.27, uncostedCalls: 0 },
  },
  {
    id: 'run-sl-0007', workflowId: 'startup-launch', name: 'Startup creation and launch', projectId: 'launch-lab', status: 'BLOCKED', progress: 0.08, currentStage: 'gate-idea',
    stages: [
      { key: 'idea', title: 'Idea', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-sl-idea'], agents: ['ceo'], dependsOn: [] },
      { key: 'problem', title: 'Problem', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-sl-problem'], agents: ['product-owner'], dependsOn: ['idea'] },
      { key: 'gate-idea', title: 'Business idea validation', kind: 'SEQUENTIAL', status: 'REVIEW', taskIds: ['task-sl-gate-idea'], agents: [], dependsOn: ['problem'], gate: 'business-idea-validation' },
      { key: 'discovery', title: 'Customers and market', kind: 'PARALLEL', status: 'DRAFT', taskIds: ['task-sl-customers', 'task-sl-market'], agents: ['product-owner', 'growth-manager'], dependsOn: ['gate-idea'] },
    ],
    validation: [{ rule: 'evidence level recorded for claims', status: 'PASS' }],
    blockers: ['Decision gate business-idea-validation waits for a human decision.'], startedAt: at(180), updatedAt: at(22),
    autopilot: { enabled: true, by: 'human', since: at(180), budgetUsd: 5, pausedReason: null, pausedAt: null, spentUsd: 0.42, uncostedCalls: 2 },
  },
  {
    id: 'run-cr-0031', workflowId: 'cross-provider-review', name: 'Cross-provider implementation and review', projectId: 'edge-infra', status: 'FAILED', progress: 0.34, currentStage: 'review',
    stages: [
      { key: 'implement', title: 'Implement', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-cr-implement'], agents: ['senior-engineer'], dependsOn: [] },
      { key: 'review', title: 'Review', kind: 'SEQUENTIAL', status: 'FAILED', taskIds: ['task-cr-review'], agents: ['qa-engineer'], dependsOn: ['implement'] },
      { key: 'consolidate', title: 'Consolidate', kind: 'SEQUENTIAL', status: 'BLOCKED', taskIds: ['task-cr-consolidate'], agents: ['tech-lead'], dependsOn: ['implement', 'review'] },
    ],
    validation: [{ rule: 'reviewer provider differs from implementer', status: 'FAIL', detail: 'reviewer mission did not start' }],
    blockers: ['Codex execution is not supported in the sandbox on this host. Reassign the review to another execution provider.'],
    startedAt: at(90), updatedAt: at(48),
    autopilot: { enabled: false, by: 'autopilot', since: at(90), budgetUsd: 5, pausedReason: 'No progress after 3 attempts in a row (3 FAILED). Look at the blocked or failed task, fix the cause, then turn the autopilot on again.', pausedAt: at(50), spentUsd: 2.1, uncostedCalls: 0 },
  },
  {
    id: OD, workflowId: 'objective-delivery', name: 'Objective delivery', projectId: 'launch-lab', status: 'RUNNING', progress: 7 / 11, currentStage: 'work:competitors',
    objective: DEMO_OBJECTIVE,
    stages: [
      { key: 'clarify', title: 'Clarify objective, scope and constraints', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-clarify'], agents: ['project-manager'], dependsOn: [] },
      { key: 'plan', title: 'Decompose the objective into a task plan', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-plan'], agents: ['project-manager'], dependsOn: ['clarify'] },
      { key: 'plan-approval', title: 'Approval of the plan', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-plan-approval'], agents: [], dependsOn: ['plan'], gate: 'plan-approval' },
      { key: 'breakdown', title: 'Break the approved plan into executable tasks', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-breakdown'], agents: ['project-manager'], dependsOn: ['plan', 'plan-approval'] },
      { key: 'breakdown-approval', title: 'Human approval of the task list', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-breakdown-approval'], agents: [], dependsOn: ['breakdown'], gate: 'breakdown-approval' },
      { key: 'create-tasks', title: 'Create the approved tasks', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-create'], agents: [], dependsOn: ['breakdown-approval'] },
      { key: 'work:market-size', title: 'Estimate the market size', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: ['task-od-w-market'], agents: ['growth-manager'], dependsOn: [] },
      { key: 'work:competitors', title: 'Compare five competitors', kind: 'SEQUENTIAL', status: 'RUNNING', taskIds: ['task-od-w-competitors'], agents: ['business-developer'], dependsOn: [] },
      { key: 'work:segments', title: 'Describe three customer segments', kind: 'SEQUENTIAL', status: 'RUNNING', taskIds: ['task-od-w-segments'], agents: ['product-owner'], dependsOn: ['work:market-size'] },
      { key: 'work:recommendation', title: 'Write the go or no-go recommendation', kind: 'SEQUENTIAL', status: 'BLOCKED', taskIds: ['task-od-w-reco'], agents: ['ceo'], dependsOn: ['work:competitors', 'work:segments'] },
      { key: 'delivery-acceptance', title: 'Acceptance of the delivered work', kind: 'SEQUENTIAL', status: 'BLOCKED', taskIds: ['task-od-acceptance'], agents: [], dependsOn: ['work:recommendation'], gate: 'delivery-acceptance' },
    ],
    validation: [], blockers: [], startedAt: at(120), updatedAt: at(3),
    chain: { active: true, startedAt: at(8), trigger: 'autopilot' },
    autopilot: { enabled: true, by: 'human', since: at(120), budgetUsd: 3, pausedReason: null, pausedAt: null, spentUsd: 0.61, uncostedCalls: 0 },
  },
];

const AGENT_DEFS: [string, string, string, string, string[]][] = [
  ['ceo', 'Chief Executive Officer', 'executive', 'Sets direction and makes business decisions at gates.', ['ai.reasoning']],
  ['product-owner', 'Product Owner', 'product', 'Owns problem definition, value proposition and backlog.', ['ai.reasoning']],
  ['project-manager', 'Project Manager', 'project-management', 'Plans, tracks and reports on delivery.', ['ai.reasoning']],
  ['cto', 'Chief Technology Officer', 'engineering', 'Owns technical strategy and architecture decisions.', ['ai.reasoning']],
  ['tech-lead', 'Tech Lead', 'engineering', 'Discovers, plans and reviews technical work.', ['ai.reasoning', 'fs.read']],
  ['senior-engineer', 'Senior Engineer', 'engineering', 'Implements complex changes inside the sandbox.', ['agent.execution', 'fs.write']],
  ['software-engineer', 'Software Engineer', 'engineering', 'Implements scoped changes inside the sandbox.', ['agent.execution', 'fs.write']],
  ['task-operator', 'Task Operator', 'engineering', 'Runs bounded operational missions.', ['agent.execution']],
  ['qa-engineer', 'QA Engineer', 'engineering', 'Verifies work against acceptance criteria.', ['test.execution']],
  ['ui-ux-designer', 'UI/UX Designer', 'engineering', 'Designs interfaces and user flows.', ['ai.reasoning']],
  ['growth-manager', 'Growth Manager', 'marketing', 'Researches markets and acquisition channels.', ['ai.reasoning']],
  ['community-manager', 'Community Manager', 'communications', 'Plans community engagement.', ['ai.reasoning']],
  ['content-writer', 'Content Writer', 'communications', 'Writes documentation and content.', ['ai.reasoning']],
  ['business-developer', 'Business Developer', 'sales', 'Analyses competitors and partnerships.', ['ai.reasoning']],
  ['customer-success-manager', 'Customer Success Manager', 'customer-success', 'Designs onboarding and support.', ['ai.reasoning']],
  ['finance-manager', 'Finance Manager', 'operations', 'Models revenue, pricing and costs.', ['ai.reasoning']],
  ['operations-manager', 'Operations Manager', 'operations', 'Owns operational processes and runbooks.', ['ai.reasoning']],
];

export const demoAgents: Agent[] = AGENT_DEFS.map(([id, name, domain, mission, caps]) => {
  const assigned = demoTasks.filter((t) => t.assignedAgent === id && ['READY', 'RUNNING', 'REVIEW', 'BLOCKED'].includes(t.status));
  const done = demoTasks.filter((t) => t.assignedAgent === id && ['COMPLETED', 'FAILED'].includes(t.status));
  const running = assigned.some((t) => t.status === 'RUNNING');
  const provider = running ? (demoTasks.find((t) => t.assignedAgent === id && t.status === 'RUNNING')?.provider ?? null) : null;
  return {
    id, name, domain, mission, requiredCapabilities: caps, provider,
    status: running ? 'ACTIVE' : assigned.length ? 'IDLE' : 'INACTIVE',
    assignedTaskIds: assigned.map((t) => t.id),
    recentResults: done.map((t) => ({ taskId: t.id, status: t.status, at: t.updatedAt })),
  };
});

export const demoProviders: Provider[] = [
  { id: 'anthropic', name: 'Anthropic API', kind: 'ai', availability: 'NOT_CONFIGURED', version: null, auth: 'UNKNOWN', capabilities: ['text', 'tool calling', 'structured output'], selectionPolicy: 'tier based model selection', activeMissions: null, limitations: ['Implemented, never called: no API key configured.'] , checkedAt: null, lastSuccessAt: null, lastFailureAt: null, login: null },
  { id: 'openai', name: 'OpenAI API', kind: 'ai', availability: 'NOT_CONFIGURED', version: null, auth: 'UNKNOWN', capabilities: ['text', 'tool calling', 'structured output'], selectionPolicy: 'tier based model selection', activeMissions: null, limitations: ['Implemented, never called: no API key configured.'] , checkedAt: null, lastSuccessAt: null, lastFailureAt: null, login: null },
  { id: 'gemini', name: 'Google Gemini API', kind: 'ai', availability: 'NOT_CONFIGURED', version: null, auth: 'UNKNOWN', capabilities: ['text', 'structured output'], selectionPolicy: 'tier based model selection', activeMissions: null, limitations: ['Implemented, never called: no API key configured.'] , checkedAt: null, lastSuccessAt: null, lastFailureAt: null, login: null },
  { id: 'xai', name: 'xAI API (Grok)', kind: 'ai', availability: 'NOT_CONFIGURED', version: null, auth: 'UNKNOWN', capabilities: ['text', 'tool calling', 'structured output'], selectionPolicy: 'tier based model selection', activeMissions: null, limitations: ['Implemented, never called: no API key configured.'] , checkedAt: null, lastSuccessAt: null, lastFailureAt: null, login: null },
  { id: 'ollama', name: 'Ollama (local)', kind: 'ai', availability: 'AVAILABLE', version: '0.x (demo)', auth: 'NOT_REQUIRED', capabilities: ['text', 'structured output', 'local only'], selectionPolicy: 'primary model with fallback model', activeMissions: 0, limitations: ['Model quality depends on locally installed models.'] , checkedAt: at(240), lastSuccessAt: at(35), lastFailureAt: null, login: null },
  { id: 'claude-code', name: 'Claude Code', kind: 'agent', availability: 'AVAILABLE', version: '2.x (demo)', auth: 'UNKNOWN', capabilities: ['agent missions', 'live events', 'session continuation', 'PreToolUse guard hook'], selectionPolicy: 'default execution provider', activeMissions: 1, limitations: ['Runs inside the KELVYRON sandbox with an approval broker.'] , checkedAt: at(240), lastSuccessAt: at(12), lastFailureAt: at(190), login: null },
  { id: 'codex', name: 'Codex CLI', kind: 'agent', availability: 'UNAVAILABLE', version: null, auth: 'UNKNOWN', capabilities: ['agent missions', 'JSONL events', 'session continuation'], selectionPolicy: 'not selectable while unavailable', activeMissions: 0, limitations: ['Execution not supported: Codex cannot start its own sandbox inside the KELVYRON sandbox, missions fail closed.', 'KELVYRON does not inject Codex native hooks.'] , checkedAt: at(240), lastSuccessAt: null, lastFailureAt: null, login: null },
];

export const demoApprovals: Approval[] = [
  { id: 'apr-7f3c21', status: 'PENDING', action: 'git.push', class: 'EXTERNAL', target: 'origin/feature/invoice-export', environment: 'billing-api', scope: 'single push of the current branch', requestedBy: 'senior-engineer', requestedAt: at(6), expiresAt: inMinutes(54), taskId: 'task-sd-implement', context: 'Push the implementation branch so CI can run. No force push.', auditRef: 'audit#1842' },
  { id: 'apr-1b9e04', status: 'PENDING', action: 'gate.decision', class: 'SENSITIVE', target: 'business-idea-validation', environment: 'launch-lab', scope: 'workflow gate run-sl-0007', requestedBy: 'orchestrator', requestedAt: at(22), expiresAt: null, taskId: 'task-sl-gate-idea', context: 'Decide whether the startup idea proceeds to market research.', auditRef: 'audit#1830' },
  { id: 'apr-c4d811', status: 'PENDING', action: 'fs.delete', class: 'DESTRUCTIVE', target: 'billing-api/legacy/export_v1/', environment: 'billing-api', scope: 'directory removal inside the workspace', requestedBy: 'senior-engineer', requestedAt: at(3), expiresAt: inMinutes(27), taskId: 'task-sd-implement', context: 'Remove the deprecated export module replaced by the new endpoint.', auditRef: 'audit#1845' },
  { id: 'apr-3a1f90', status: 'APPROVED', action: 'git.merge.worktree', class: 'SENSITIVE', target: 'edge-infra/main', environment: 'edge-infra', scope: 'merge the reviewed policy worktree', requestedBy: 'tech-lead', requestedAt: at(40), expiresAt: null, taskId: 'task-cr-consolidate', context: 'Merge the egress policy worktree once the review findings are consolidated.', auditRef: 'audit#1838', decidedBy: 'human (cli)' },
  { id: 'apr-55aa10', status: 'APPROVED', action: 'plan.approve', class: 'LOCAL_WRITE', target: 'implementation-plan-approval', environment: 'billing-api', scope: 'workflow gate run-sd-0142', requestedBy: 'orchestrator', requestedAt: at(150), expiresAt: null, taskId: 'task-sd-plan', context: null, auditRef: 'audit#1790', decidedBy: 'human (cli)' },
  { id: 'apr-0e7731', status: 'REJECTED', action: 'net.fetch', class: 'EXTERNAL', target: 'https://example.com/pricing', environment: 'launch-lab', scope: 'one GET request', requestedBy: 'growth-manager', requestedAt: at(400), expiresAt: null, taskId: null, context: 'Fetch competitor pricing page.', auditRef: 'audit#1702', decidedBy: 'human (cli)' },
  { id: 'apr-9d2f66', status: 'EXPIRED', action: 'git.push', class: 'EXTERNAL', target: 'origin/docs/runbook', environment: 'ops-handbook', scope: 'single push', requestedBy: 'content-writer', requestedAt: at(60 * 27), expiresAt: at(60 * 26), taskId: 'task-ops-index', context: null, auditRef: 'audit#1650', decidedBy: null },
  { id: 'apr-od-plan', status: 'CONSUMED', action: 'decision.approve', class: 'SENSITIVE', target: 'gate:run-od-0003:plan-approval', environment: 'local', scope: 'Approval of the plan', requestedBy: 'orchestrator', requestedAt: at(104), expiresAt: null, taskId: 'task-od-plan-approval', context: 'Decision gate: Human approval of the plan', auditRef: 'audit#1901', decidedBy: 'operator' },
  { id: 'apr-od-breakdown', status: 'CONSUMED', action: 'decision.approve', class: 'SENSITIVE', target: 'gate:run-od-0003:breakdown-approval', environment: 'local', scope: 'Human approval of the task list', requestedBy: 'orchestrator', requestedAt: at(84), expiresAt: null, taskId: 'task-od-breakdown-approval', context: 'Decision gate: Human approval of the task list. Approving creates 4 tasks that then run by themselves: market-size (research); competitors (research); segments (analysis) after market-size; recommendation (document) after competitors, segments.', auditRef: 'audit#1912', decidedBy: 'operator' },
].map((a) => ({ decidedBy: null, integrity: 'VALID', ...a }) as Approval);

export const demoSecurityReport: SecurityReport = {
  selfTestAt: at(30),
  capabilities: [
    { id: 'sandbox', name: 'Agent sandbox (bubblewrap)', area: 'Sandbox', status: 'PASS', detail: 'Self-test probes blocked for every listed vector.', verifiedAt: at(30) },
    { id: 'egress-proxy', name: 'Egress proxy', area: 'Network isolation', status: 'PASS', detail: 'Only declared provider hosts reachable.', verifiedAt: at(30) },
    { id: 'filesystem-isolation', name: 'Filesystem isolation', area: 'Filesystem isolation', status: 'PASS', detail: 'Protected data outside the workspace is not visible.', verifiedAt: at(30) },
    { id: 'env-allowlist', name: 'Environment allowlist', area: 'Credential isolation', status: 'PASS', detail: 'Only allowlisted variable names passed to missions.', verifiedAt: at(30) },
    { id: 'workspace-manifest', name: 'Workspace manifest', area: 'Workspace integrity', status: 'UNKNOWN', detail: 'No manifest verification recorded for this session.', verifiedAt: null },
    { id: 'approval-broker', name: 'Approval broker', area: 'Approval broker', status: 'PASS', detail: 'Agent sessions cannot approve their own requests.', verifiedAt: at(30) },
    { id: 'approval-identity', name: 'Separate approval service identity', area: 'Approval broker', status: 'SKIP', detail: 'Requires root, not configured.', verifiedAt: null },
    { id: 'keyed-audit', name: 'Keyed audit log', area: 'Audit integrity', status: 'PASS', detail: 'HMAC chain and signed head verified.', verifiedAt: at(30) },
    { id: 'codex-sandbox', name: 'Codex nested sandbox', area: 'Sandbox', status: 'FAIL', detail: 'Nested user namespaces blocked by AppArmor; Codex missions fail closed.', verifiedAt: at(30) },
  ],
  knownVulnerabilities: ['Git hooks can be bypassed by a user with git options (PARTIAL control).'],
  residualRisks: [
    'Approval service runs under the same system user as agents.',
    'Live provider APIs (Anthropic, OpenAI, Gemini) never exercised.',
  ],
};

export const demoActivity: ActivityEvent[] = [
  { id: 'ev-12', type: 'approval.requested', category: 'approval', severity: 'warning', securityCritical: true, message: 'Destructive approval requested: fs.delete billing-api/legacy/export_v1/', subject: 'apr-c4d811', at: at(3) },
  { id: 'ev-11', type: 'approval.requested', category: 'approval', severity: 'warning', securityCritical: true, message: 'External approval requested: git.push origin/feature/invoice-export', subject: 'apr-7f3c21', at: at(6) },
  { id: 'ev-10', type: 'workflow.progress.changed', category: 'workflow', severity: 'info', securityCritical: false, message: 'Software delivery reached stage implement (50%)', subject: 'run-sd-0142', at: at(38) },
  { id: 'ev-09', type: 'agent.started', category: 'agent', severity: 'info', securityCritical: false, message: 'senior-engineer started a mission with claude-code', subject: 'task-sd-implement', at: at(38) },
  { id: 'ev-08', type: 'task.status.changed', category: 'task', severity: 'info', securityCritical: false, message: 'task-sd-implement moved from blocked to ready: approval granted', subject: 'task-sd-implement', at: at(40) },
  { id: 'ev-07', type: 'agent.failed', category: 'agent', severity: 'error', securityCritical: false, message: 'qa-engineer mission failed closed: codex nested sandbox unavailable', subject: 'task-cr-review', at: at(65) },
  { id: 'ev-06', type: 'security.alert.created', category: 'security', severity: 'critical', securityCritical: true, message: 'Sandbox self-test failed: Codex nested sandbox', subject: 'codex-sandbox', at: at(66) },
  { id: 'ev-05', type: 'provider.status.changed', category: 'provider', severity: 'warning', securityCritical: false, message: 'codex marked unavailable for execution', subject: 'codex', at: at(66) },
  { id: 'ev-04', type: 'workflow.started', category: 'workflow', severity: 'info', securityCritical: false, message: 'Cross-provider review started for edge-infra', subject: 'run-cr-0031', at: at(90) },
  { id: 'ev-03', type: 'approval.resolved', category: 'approval', severity: 'info', securityCritical: true, message: 'plan.approve approved through the CLI trusted channel', subject: 'apr-55aa10', at: at(150) },
  { id: 'ev-02', type: 'agent.completed', category: 'agent', severity: 'info', securityCritical: false, message: 'tech-lead completed task-sd-plan', subject: 'task-sd-plan', at: at(150) },
  { id: 'ev-01', type: 'runtime.status.changed', category: 'runtime', severity: 'info', securityCritical: false, message: 'Runtime 0.1.0 started with SQLite storage', subject: null, at: at(300) },
];

// ---------------------------------------------------------------- archive (paging demo)
// Older, finished records generated so demo mode has more than one page of tasks, workflow runs,
// approval history and activity, and exercises "Load more" exactly like live mode. All of them are
// finished and older than two days: they never change the Brief, the counters or what needs attention.
const DAY_MIN = 60 * 24;
const pad = (i: number) => String(i).padStart(3, '0');
const ARCHIVE_TOPICS = ['Refresh onboarding page', 'Rotate staging certificates', 'Update dependency report', 'Translate help article', 'Clean up stale branches', 'Summarize weekly metrics'];

export const demoArchiveTasks: Task[] = Array.from({ length: 140 }, (_, i) => task({
  id: `task-arc-${pad(i)}`, title: `${ARCHIVE_TOPICS[i % ARCHIVE_TOPICS.length]} #${i + 1}`, type: i % 3 ? 'documentation' : 'maintenance',
  mode: 'GENERIC_MODE', projectId: 'ops-handbook', status: i % 9 === 0 ? 'CANCELLED' : 'COMPLETED', priority: 30 + (i % 5) * 5,
  assignedAgent: i % 2 ? 'content-writer' : 'operations-manager', attempts: 1,
  createdAt: at(DAY_MIN * 3 + i * 90), updatedAt: at(DAY_MIN * 3 + i * 90 - 30),
}));

export const demoArchiveWorkflowRuns: WorkflowRun[] = Array.from({ length: 64 }, (_, i) => ({
  id: `run-arc-${pad(i)}`, workflowId: 'docs-refresh', name: 'Documentation refresh', projectId: 'ops-handbook',
  status: i % 7 === 0 ? 'CANCELLED' : 'COMPLETED', progress: i % 7 === 0 ? 0.5 : 1, currentStage: null,
  stages: [{ key: 'draft', title: 'Draft', kind: 'SEQUENTIAL', status: 'COMPLETED', taskIds: [], agents: ['content-writer'], dependsOn: [], gate: null }],
  validation: [], blockers: [], startedAt: at(DAY_MIN * 3 + i * 240), updatedAt: at(DAY_MIN * 3 + i * 240 - 60),
}));

const ARCHIVE_DECISIONS = ['APPROVED', 'REJECTED', 'CONSUMED', 'EXPIRED'] as const;
// 71 archived plus apr-3a1f90 above keep 75 decided approvals in the demo.
export const demoArchiveApprovals: Approval[] = Array.from({ length: 71 }, (_, i) => {
  const status = ARCHIVE_DECISIONS[i % ARCHIVE_DECISIONS.length];
  return {
    id: `apr-arc-${pad(i)}`, status, action: i % 2 ? 'git.push' : 'fs.write', class: i % 2 ? 'EXTERNAL' : 'LOCAL_WRITE',
    target: i % 2 ? `origin/docs/refresh-${i}` : `ops-handbook/pages/page-${i}.md`, environment: 'ops-handbook', scope: 'single change',
    requestedBy: 'content-writer', requestedAt: at(DAY_MIN * 3 + i * 120), expiresAt: null, taskId: null, context: null,
    auditRef: `audit#${1500 - i}`, decidedBy: status === 'EXPIRED' ? null : 'human (cli)', integrity: 'VALID',
  };
});

export const demoArchiveActivity: ActivityEvent[] = Array.from({ length: 160 }, (_, i) => ({
  id: `ev-arc-${pad(i)}`, type: i % 2 ? 'task.status.changed' : 'agent.completed', category: i % 2 ? 'task' : 'agent', severity: 'info',
  securityCritical: false, message: i % 2 ? `task-arc-${pad(i % 140)} moved from running to completed` : `content-writer completed task-arc-${pad(i % 140)}`,
  subject: `task-arc-${pad(i % 140)}`, at: at(DAY_MIN * 3 + i * 45),
}));

// Missions and deliverables linked to tasks (task view drawer). Same fields as GET /tasks/{id}.
// Comments, decisions and acceptance criterion status (GET /tasks/{id}). Criteria statuses are in
// acceptance criteria order; tasks without an entry have none recorded.
export const demoTaskNotes: Record<string, { comments: TaskComment[]; criteria?: CriterionStatusValue[] }> = {
  'task-sd-plan': {
    comments: [{ id: 'cmt-plan-1', kind: 'decision', text: 'Export as CSV first; XLSX is out of scope for this release.', by: 'human', at: at(160) }],
    criteria: ['MET', 'MET'],
  },
  'task-sd-implement': {
    comments: [
      { id: 'cmt-impl-1', kind: 'comment', text: 'Keep the endpoint behind the invoices.export feature flag until QA signs off.', by: 'human', at: at(36) },
      { id: 'cmt-impl-2', kind: 'comment', text: 'Unit tests added for pagination of large exports.\nLint still has two warnings in src/export/csv.ts.', by: 'claude-code-session', at: at(12) },
    ],
    criteria: ['MET', 'NOT_MET', 'PENDING'],
  },
  'task-sl-gate-idea': {
    comments: [{ id: 'cmt-gate-1', kind: 'comment', text: 'Problem statement reviewed; waiting on the go or no-go decision.', by: 'product-owner', at: at(20) }],
  },
};

export const demoMissions: (Mission & { taskId: string })[] = [
  { id: 'msn-sd-impl-1', taskId: 'task-sd-implement', status: 'RUNNING', provider: 'claude-code', kind: 'implementation', reason: null, createdAt: at(38), updatedAt: at(2) },
  { id: 'msn-cr-review-1', taskId: 'task-cr-review', status: 'FAILED', provider: 'codex', kind: 'review', reason: 'codex mission failed closed: nested sandbox unavailable', createdAt: at(66), updatedAt: at(65) },
  { id: 'msn-sd-plan-1', taskId: 'task-sd-plan', status: 'COMPLETED', provider: 'claude-code', kind: 'planning', reason: null, createdAt: at(198), updatedAt: at(150) },
];
export const demoDeliverables: (Deliverable & { taskId: string })[] = [
  { id: 'dlv-discovery-1', taskId: 'task-sd-discover', name: 'Discovery report', version: 1, status: 'VALIDATED', producedBy: 'tech-lead', createdAt: at(200) },
  { id: 'dlv-plan-2', taskId: 'task-sd-plan', name: 'Implementation plan', version: 2, status: 'VALIDATED', producedBy: 'tech-lead', createdAt: at(150) },
  { id: 'dlv-idea-1', taskId: 'task-sl-idea', name: 'Idea brief', version: 1, status: 'DRAFT', producedBy: 'ceo', createdAt: at(30) },
  { id: 'dlv-od-plan', taskId: 'task-od-plan', name: 'Plan', version: 1, status: 'VALIDATED', producedBy: 'project-manager', createdAt: at(105) },
  { id: 'dlv-od-breakdown', taskId: 'task-od-breakdown', name: 'Task breakdown', version: 1, status: 'VALIDATED', producedBy: 'project-manager', createdAt: at(86) },
  { id: 'dlv-od-market', taskId: 'task-od-w-market', name: 'Market size note', version: 1, status: 'VALIDATED', producedBy: 'growth-manager', createdAt: at(56) },
];

// Usage. Demonstration figures, fictional like every demo record; "not reported" (null)
// is shown where a real provider of that kind reports nothing (Codex reports no cost, Ollama no usage).
const zeroTotals = { calls: 0, failures: 0, usageReportedCalls: 0, usageUnreportedCalls: 0, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reportedCostUsd: null, reportedCostCalls: 0, estimatedCostUsd: null, estimatedCostCalls: 0 };
export const demoUsageGroups: UsageGroup[] = [
  { ...zeroTotals, key: 'claude-code', label: 'claude-code', calls: 6, usageReportedCalls: 6, inputTokens: 184_000, outputTokens: 22_400, cacheReadTokens: 910_000, cacheWriteTokens: 41_000, reportedCostUsd: 3.84, reportedCostCalls: 6 },
  { ...zeroTotals, key: 'codex', label: 'codex', calls: 3, failures: 1, usageReportedCalls: 3, inputTokens: 96_000, outputTokens: 8_100, cacheReadTokens: 12_000 },
  { ...zeroTotals, key: 'anthropic', label: 'anthropic', calls: 11, usageReportedCalls: 11, inputTokens: 42_000, outputTokens: 9_800, estimatedCostUsd: 0.27, estimatedCostCalls: 11 },
  { ...zeroTotals, key: 'ollama', label: 'ollama', calls: 4, usageUnreportedCalls: 4 },
];
export const demoProviderSettings: ProviderSettings = {
  providers: [
    { id: 'anthropic', kind: 'ai', detected: true, authenticated: true, method: 'API key (environment variable ANTHROPIC_API_KEY)', lastCheckAt: null, key: { provider: 'anthropic', variable: 'ANTHROPIC_API_KEY', stored: false, last4: null, updatedAt: null, environmentSet: true, source: 'environment', protection: null } },
    { id: 'openai', kind: 'ai', detected: false, authenticated: null, method: 'none', lastCheckAt: null, key: { provider: 'openai', variable: 'OPENAI_API_KEY', stored: false, last4: null, updatedAt: null, environmentSet: false, source: 'none', protection: null } },
    { id: 'ollama', kind: 'ai', detected: null, authenticated: null, method: 'local (no key)', lastCheckAt: null, key: null },
    { id: 'claude-code', kind: 'agent', detected: true, authenticated: true, method: 'CLI login, managed by the agent CLI itself (not from the web UI)', lastCheckAt: null, key: null },
  ],
  settings: [
    { path: 'providers.ai.order', label: 'AI provider order', kind: 'order', options: ['anthropic', 'openai', 'gemini', 'xai', 'ollama'], min: null, max: null, nullable: false, value: ['anthropic', 'openai', 'gemini', 'xai', 'ollama'] },
    { path: 'resources.maxConcurrency', label: 'Maximum concurrent tasks', kind: 'int', options: [], min: 1, max: 16, nullable: false, value: 5 },
    { path: 'resources.budgetUsd', label: 'Project budget (USD, estimated cost)', kind: 'usd', options: [], min: 0, max: 100000, nullable: true, value: null },
  ],
  writable: false, notWritableReason: 'Demo mode: provider keys and settings cannot be changed.', storeError: null, storeWarning: null, keyStorage: null,
  note: 'Keys are write-only: only whether one is set, at most its last 4 characters and when it changed are ever shown.',
};

// What waits for a person besides approvals (GET /attention "work"), consistent with the tasks above.
export const demoAttentionWork: AttentionWorkItem[] = [
  { kind: 'failed', needsYou: true, runId: 'run-cr-0031', taskId: 'task-cr-review', title: 'Independent review of policy update', reason: 'Failed: codex mission failed closed: nested sandbox unavailable. Not retried automatically: the error (PERMISSION_DENIED) is not a passing one.', since: at(66), until: null, command: 'kelvyron task retry task-cr-review', runSpentUsd: 0.84 },
  { kind: 'review', needsYou: true, runId: 'run-sl-0007', taskId: 'task-sl-gate-idea', title: 'Business idea validation gate', reason: 'Waiting for a human review of its result.', since: at(30), until: null, command: 'kelvyron task review task-sl-gate-idea --accept|--reject', runSpentUsd: 1.12 },
];

// The audit log (GET /audit): newest first in the API; seq counts from the oldest entry.
const AUDIT_ROWS: [minutesAgo: number, type: string, actor: string, data: Record<string, unknown>][] = [
  [180, 'workflow.started', 'cli', { runId: 'run-sl-0007', workflow: 'objective-delivery' }],
  [176, 'task.created', 'orchestrator', { taskId: 'task-sl-clarify', runId: 'run-sl-0007' }],
  [150, 'task.transition', 'orchestrator', { taskId: 'task-sl-clarify', to: 'COMPLETED' }],
  [120, 'approval.requested', 'orchestrator', { approvalId: 'apr-5e20a1', action: 'decision.approve' }],
  [96, 'approval.granted', 'operator', { approvalId: 'apr-5e20a1', factor: 'passkey' }],
  [95, 'knowledge.added', 'operator', { id: 'k-plan-sl', kind: 'strategic-decision', status: 'VERIFIED' }],
  [70, 'task.retry.scheduled', 'autopilot', { taskId: 'task-cr-scan', errorClass: 'RATE_LIMIT', nextAt: 'in 2 min' }],
  [66, 'task.retry.auto', 'autopilot', { taskId: 'task-cr-scan', attempt: 1, of: 2 }],
  [66, 'task.transition', 'orchestrator', { taskId: 'task-cr-review', to: 'FAILED', reason: 'nested sandbox unavailable' }],
  [40, 'egress.denied', 'broker', { host: 'example.invalid', reason: 'not in the allowlist' }],
  [30, 'task.transition', 'orchestrator', { taskId: 'task-sl-gate-idea', to: 'REVIEW' }],
  [12, 'config.set', 'cli', { key: 'autopilot.budgetUsd', value: 5 }],
];
const hex = (n: number) => ((n * 2654435761) >>> 0).toString(16).padStart(8, '0').repeat(2);
export const demoAudit: AuditEntry[] = AUDIT_ROWS.map(([m, type, actor, d], i) => ({
  id: `audit-${String(i + 1).padStart(6, '0')}`, seq: i + 1, at: at(m), type, actor, data: JSON.stringify(d),
  hash: hex(i + 7), prev: i ? hex(i + 6) : null, signed: true,
}));
export const demoAuditIntegrity: AuditIntegrity = {
  valid: true, entries: demoAudit.length, reason: null, brokenAt: null, signed: true, anchored: true,
  unauthenticatedLegacyEntries: 0, acknowledgedIncidents: 0, pendingRecovery: false, lastEntryAt: demoAudit[demoAudit.length - 1].at, checkedAt: at(0),
};

// Decisions and operational memory (GET /knowledge).
const knowledge = (id: string, kind: string, statement: string, status: KnowledgeEntry['status'], source: string, by: string | null, m: number, extra: Partial<KnowledgeEntry> = {}): KnowledgeEntry => ({
  id, kind, statement, status, source, by, approvalId: null, taskId: null, runId: null, verifiedBy: status === 'VERIFIED' && source !== 'human' ? 'operator' : null,
  version: 1, createdAt: at(m), updatedAt: at(m), history: [{ at: at(m), event: 'CREATED', by: by ?? 'unknown' }], ...extra,
});
export const demoKnowledge: KnowledgeEntry[] = [
  knowledge('k-plan-sl', 'strategic-decision', 'Validate the business idea before any build: approved', 'VERIFIED', 'human', 'operator', 95, { approvalId: 'apr-5e20a1', taskId: 'task-sl-plan', runId: 'run-sl-0007' }),
  knowledge('k-scope-cr', 'product-decision', 'Policy updates ship behind an independent review by another provider', 'VERIFIED', 'human', 'operator', 600),
  knowledge('k-stack', 'fact', 'The project builds with Node 24 and has no runtime dependency', 'VERIFIED', 'research', 'research-agent', 1400, { version: 2, history: [{ at: at(1500), event: 'CREATED', by: 'research-agent' }, { at: at(1400), event: 'VERIFIED', by: 'operator' }] }),
  knowledge('k-lesson-sandbox', 'lesson', 'Codex missions fail closed when the nested sandbox is unavailable: run them on the host profile', 'UNVERIFIED', 'ai', 'codex', 60, { taskId: 'task-cr-review', runId: 'run-cr-0031' }),
  knowledge('k-old-budget', 'constraint', 'Monthly AI spend stays under 20 USD', 'DEPRECATED', 'human', 'operator', 9000, { version: 3, history: [{ at: at(12000), event: 'CREATED', by: 'operator' }, { at: at(9000), event: 'DEPRECATED', by: 'operator' }] }),
];

// The Execution Guard rules (GET /policies), a subset of runtime/security/classification.mjs.
const OPS: [string, ApprovalClass][] = [
  ['fs.read', 'READ_ONLY'], ['git.status', 'READ_ONLY'], ['git.diff', 'READ_ONLY'], ['report.generate', 'READ_ONLY'],
  ['fs.write', 'LOCAL_WRITE'], ['task.create', 'LOCAL_WRITE'], ['test.execute', 'LOCAL_WRITE'], ['git.branch.create', 'LOCAL_WRITE'],
  ['agent.execute', 'SENSITIVE'], ['git.commit', 'SENSITIVE'], ['db.migrate', 'SENSITIVE'], ['decision.approve', 'SENSITIVE'],
  ['fs.delete', 'DESTRUCTIVE'], ['git.reset.hard', 'DESTRUCTIVE'], ['db.reset', 'DESTRUCTIVE'],
  ['ai.invoke.remote', 'EXTERNAL'], ['git.push', 'EXTERNAL'], ['deploy', 'EXTERNAL'], ['research.web', 'EXTERNAL'],
];
const NEEDS: ApprovalClass[] = ['SENSITIVE', 'DESTRUCTIVE', 'EXTERNAL'];
const PRE = ['ai.invoke.remote'];
// Same wording as the runtime (runtime/api/server.mjs, CLASS_TEXT).
const CLASS_DESC: Record<ApprovalClass, string> = {
  READ_ONLY: 'Reads only. Runs without approval.',
  LOCAL_WRITE: 'Changes project files or state on this computer. Runs without approval, inside the guards (sandbox, scope).',
  SENSITIVE: "Can change what runs or what is decided (commits, agent executions, decisions). Needs a person's approval.",
  DESTRUCTIVE: "Deletes or overwrites what may not come back. Needs a person's approval and can never be pre-authorized.",
  EXTERNAL: "Reaches outside this computer (push, deploy, remote AI call, payment). Needs a person's approval.",
};
export const demoPolicies: PolicySet = {
  unknownClass: 'SENSITIVE', neverPreauthorizable: ['DESTRUCTIVE'],
  classes: (Object.keys(CLASS_DESC) as ApprovalClass[]).map((c) => ({ class: c, requiresApproval: NEEDS.includes(c), description: CLASS_DESC[c], operations: OPS.filter(([, x]) => x === c).length })),
  operations: [...OPS].sort(([a], [b]) => a.localeCompare(b)).map(([action, cls]) => ({ action, class: cls, requiresApproval: NEEDS.includes(cls) && !PRE.includes(action), preAuthorized: PRE.includes(action) })),
  preAuthorized: PRE,
};

/** Illustrative project settings (GET /settings). Nothing is changed in demo mode. */
export const demoProjectSettings: ProjectSettings = {
  settings: [
    { path: 'mode', section: 'project', label: 'Operating mode', kind: 'choice', options: ['GENERIC_MODE', 'PROJECT_MODE', 'STARTUP_MODE', 'CUSTOM_MODE'], min: null, max: null, maxLength: null, nullable: false, value: 'PROJECT_MODE' },
    { path: 'language', section: 'project', label: 'Language of AI output and agent missions', kind: 'choice', options: ['en', 'fr'], min: null, max: null, maxLength: null, nullable: true, value: null },
    { path: 'resources.maxRetries', section: 'execution', label: 'Retries after a failed task', kind: 'int', options: [], min: 0, max: 10, maxLength: null, nullable: false, value: 2 },
    { path: 'resources.taskTimeoutMs', section: 'execution', label: 'Task timeout (minutes)', kind: 'minutes', options: [], min: 1, max: 1440, maxLength: null, nullable: false, value: 30 },
    { path: 'deliverables.export.organization', section: 'deliverables', label: 'Organization on exported documents', kind: 'text', options: [], min: null, max: null, maxLength: 120, nullable: true, value: 'Acme Labs' },
    { path: 'deliverables.export.accentColor', section: 'deliverables', label: 'Accent color of exported documents', kind: 'color', options: [], min: null, max: null, maxLength: null, nullable: false, value: '#1F6FEB' },
    { path: 'deliverables.export.language', section: 'deliverables', label: 'Language of exported documents', kind: 'choice', options: ['en', 'fr'], min: null, max: null, maxLength: null, nullable: true, value: null },
    { path: 'deliverables.export.evidence', section: 'deliverables', label: 'Evidence levels in exported documents', kind: 'choice', options: ['annex', 'inline', 'none'], min: null, max: null, maxLength: null, nullable: false, value: 'annex' },
  ],
  agents: demoAgents.slice(0, 8).map((a) => ({ id: a.id, name: a.name, domain: a.domain, custom: false, status: a.status === 'INACTIVE' ? 'REGISTERED' : a.status === 'ACTIVE' ? 'RUNNING' : 'AVAILABLE', on: a.status !== 'INACTIVE', busy: a.status === 'ACTIVE' })),
  writable: false, notWritableReason: 'Demo mode: nothing is changed.',
  note: 'Saved in the project configuration, as kelvyron config set and kelvyron mode set do. Security settings, commands, network destinations and the interaction model are changed in a terminal only.',
};
