// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Every text the runtime writes for a person has its French (src/i18n/runtime.ts). The texts are read
// from the runtime sources themselves: the literal values of the displayed keys (title, reason,
// summary, ...) and the API error messages (http(STATUS, 'CODE', '...') and
// fail(res, STATUS, 'CODE', '...')). A template part `${...}` is replaced by a sample value, so a
// sentence with variable parts needs a rule of runtime.ts. A text never shown to a person is listed
// in EXEMPT with its reason (or skipped by notShown); an exemption whose text left the sources fails.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '../src/i18n';
import { runtimeText } from '../src/i18n/runtime';
import { RUNTIME_FR } from '../src/i18n/runtime-fr';
import { mapMissionAction } from '../src/services/api/mappers';

// The runtime sources, located relative to this file (frontend/tests -> runtime/).
const SOURCES = import.meta.glob('../../runtime/**/*.mjs', { query: '?raw', eager: true, import: 'default' }) as Record<string, string>;

const KEYS = ['title', 'reason', 'summary', 'note', 'purpose', 'detail', 'description', 'message', 'context', 'pausedReason', 'objective'];

// Template text -> a concrete sample, for a template whose rule needs a specific shape.
const SAMPLES: Record<string, string> = {
  'awaiting approval ${}': 'awaiting approval apr-3a1f90',
  'awaiting approval ${} (agent.execute on ${})': 'awaiting approval apr-3a1f90 (agent.execute on task-a)',
  'awaiting approval ${} (decision gate ${})': 'awaiting approval apr-3a1f90 (decision gate delivery-acceptance)',
  'awaiting approval ${} (conflicts between providers)': 'awaiting approval apr-3a1f90 (conflicts between providers)',
  'Waiting for a human decision on approval ${} (${} on ${}).': 'Waiting for a human decision on approval apr-3a1f90 (decision.approve on gate:run-a:plan-approval).',
  'Approval ${} was granted; starting uses it.': 'Approval apr-3a1f90 was granted; starting uses it.',
  'Already running${}${}. Follow it below; it cannot be started twice.': 'Already running since 2026-12-31T09:00:00.000Z (mission msn-1). Follow it below; it cannot be started twice.',
  'The task is ${}; there is nothing to start.': 'The task is completed; there is nothing to start.',
  'Waiting for ${} to complete first: ${}${}.': 'Waiting for a dependency to complete first: "Create the approved tasks" (blocked).',
  'The last attempt failed${}. Starting again returns it to READY (attempt ${} of ${}).': 'The last attempt failed (validation FAIL). Starting again returns it to READY (attempt 2 of 3).',
  'Approval ${} has waited ${} h for a decision.': 'Approval apr-3a1f90 has waited 30 h for a decision.',
  'Accept the delivered work${}': 'Accept the delivered work (for: ship the export)',
  '${} by ${}${}': 'task.created by cli (taskId=task-a)',
  'set ${}': 'set ANTHROPIC_API_KEY',
  'Created ${} task${} from the approved breakdown (${}), then a final acceptance gate (${}).': 'Created 3 tasks from the approved breakdown (apr-3a1f90), then a final acceptance gate (task-accept).',
  'Agent runs covered by the autonomy mandate ${}: ${} task${} may run in the sandbox without asking, as long as it is valid.': 'Agent runs covered by the autonomy mandate apr-3a1f90: 2 tasks may run in the sandbox without asking, as long as it is valid.',
  'Agent runs covered by the decision ${}: ${} task${} may run in the sandbox without asking again.': 'Agent runs covered by the decision apr-3a1f90: 3 tasks may run in the sandbox without asking again.',
  'executable configuration changed (${}${}): requires human review: kelvyron task review <id> --accept|--reject': 'executable configuration changed (package.json, Makefile): requires human review: kelvyron task review <id> --accept|--reject',
  'agents review ${}: ${}': 'agents review accepted: every criterion is met',
  'human review accepted${}': 'human review accepted: looks good',
  'execution timeout${}': 'execution timeout, after the computer slept for 180 min during the run',
  'human review rejected${}': 'human review rejected: tests missing',
  'no AI provider with an API key and no usable agent provider (${}); ${}': 'no AI provider with an API key and no usable agent provider (codex is not authenticated: not reported); trying the configured AI providers',
  '${} is ${} and needs no approval': 'git.status is READ_ONLY and needs no approval',
  '${} must be text.': 'The note must be text.',
  '${} must be ${} to ${} characters.': 'The comment must be 1 to 4000 characters.',
  '${} contains control or invisible formatting characters; refused.': 'The objective contains control or invisible formatting characters; refused.',
  'This approval is ${}; ${}.': 'This approval is REJECTED; it was already decided.',
};

// Exact template text -> why it is not translated.
const EXEMPT: Record<string, string> = {
  'Return the final structured result.': 'tool schema description sent to the model',
  '...': 'placeholder of a JSON template in a model prompt',
  '... (at most 1500 characters)': 'placeholder of a JSON template in a model prompt',
  'scripted test double': 'health of the test-only scripted provider',
  'KELVYRON_SCRIPTED_FILE not set': 'health of the test-only scripted provider',
  'Brave Search API': 'product name',
  'Terraform': 'product name',
  'technologies': 'reason code of an audit record',
  '${}${}': 'mandate scope plus budget, matched as a whole by its own rule',
  '${} ${}': 'task id and outcome code in the agent history',
  'rate limit': 'approval daemon release log only',
  'owner process ${} is gone': 'writer lock state, audit log only',
  'pid ${} was reused by another process (start time differs)': 'writer lock state, audit log only',
  'owner process ${} is alive': 'writer lock state, audit log only',
  'the machine rebooted since the lock was taken': 'writer lock state, audit log only',
  'stale lock being reaped by another process': 'writer lock state, audit log only',
  'lock changed hands repeatedly': 'writer lock state, audit log only',
};

// Never shown in the interface: the help line of a CLI command (summary or description in
// runtime/cli), and a purpose code (of an AI call or a passkey step-up, such as 'login' or `task:${type}`).
const notShown = (f: Found) =>
  ((f.key === 'summary' || f.key === 'description') && f.file.startsWith('runtime/cli/')) || (f.key === 'purpose' && /^[a-z][\w:.${}-]*$/.test(f.text));

type Found = { file: string; line: number; key: string; text: string };

// src[i] is a quote; returns the literal with each `${...}` replaced by `${}`, and its end.
function readLit(src: string, i: number): [string, number] | null {
  const q = src[i];
  let j = i + 1;
  let s = '';
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { const n = src[j + 1]; s += n === 'n' ? '\n' : n; j += 2; continue; }
    if (c === q) return [s, j + 1];
    if (q === '`' && c === '$' && src[j + 1] === '{') {
      let d = 1;
      let k = j + 2;
      while (k < src.length && d) {
        const ch = src[k];
        if (ch === '{') d++;
        else if (ch === '}') d--;
        else if (ch === "'" || ch === '"' || ch === '`') { const r = readLit(src, k); if (!r) return null; k = r[1]; continue; }
        k++;
      }
      s += '${}';
      j = k;
      continue;
    }
    if (q !== '`' && c === '\n') return null;
    s += c;
    j++;
  }
  return null;
}

const LITERAL_RES = [
  new RegExp(`\\b(${KEYS.join('|')})\\s*:\\s*(?=['"\`])`, 'g'),
  // Whether a task can be started and why not, and why a task is blocked (orchestrator.mjs).
  /\bout\((?:true|false),\s*'[A-Z_]+',\s*(?:[^'"`()]*\?\s*)?(?=['"`])/g,
  /\bblocked:\s*(?=['"`])/g,
  /\bhttp\(\s*\d{3}\s*,\s*'[A-Z_]+'\s*,\s*(?=['"`])/g,
  /\bfail\(\s*res\s*,\s*\d{3}\s*,\s*'[A-Z_]+'\s*,\s*(?=['"`])/g,
];

function runtimeTexts(): Found[] {
  const out: Found[] = [];
  for (const [path, src] of Object.entries(SOURCES)) {
    const file = path.replace(/^(\.\.\/)+/, '');
    for (const re of LITERAL_RES) {
      for (const m of src.matchAll(re)) {
        const r = readLit(src, m.index + m[0].length);
        if (r && r[0].trim()) out.push({ file, line: src.slice(0, m.index).split('\n').length, key: m[1] ?? 'error', text: r[0] });
      }
    }
  }
  return out;
}

const sample = (text: string) => SAMPLES[text] ?? text.replaceAll('${}', '7');

afterEach(() => setLanguageForTests('en'));

describe('runtime text coverage', () => {
  const found = runtimeTexts();

  it('reads the runtime sources', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
    expect(found.length).toBeGreaterThan(200);
  });

  it('every displayed runtime text and API error message has its French', () => {
    setLanguageForTests('fr');
    const missing = found
      .filter((f) => !notShown(f) && !Object.hasOwn(EXEMPT, f.text))
      .filter((f) => { const s = sample(f.text); return runtimeText(s) === s; })
      .map((f) => `${f.file}:${f.line}  ${JSON.stringify(f.text)}`);
    expect(missing, `runtime texts without French:\n${missing.join('\n')}`).toEqual([]);
  });

  it('the sentences built through variables (orchestrator, autonomy) have their French', () => {
    setLanguageForTests('fr');
    const built = [
      'Revised: split the export task in two',
      'Sent back for rework (1 of 2): Write the export, Test it. The agents redo them, then the work is reviewed again.',
      'Sent back for rework (2 of 2): Write the export. The agents redo it, then the work is reviewed again.',
      'Sent back by alice: Write the export. The agents redo it with the comment, then the work is accepted again.',
      'sent back by alice for rework (1); the acceptance follows in task-gate2',
      'sent back to the agents for rework (2); the acceptance follows in task-gate3',
      'The work could not be sent back for rework (provider down). The qa-reviewer: two criteria unmet',
      'The critic could not review (timeout): you decide.',
      'The agents agree on the plan and its tasks (qa-reviewer: fine). The technology choices are yours to approve: Node (runtime).',
      'The agents agree on the plan (qa-reviewer: fine). The technology choices are yours to approve: Node (runtime).',
      'The agents did not agree after 2 revisions. qa-reviewer: too vague Author (tech-lead): see the revised plan',
      'The agents may run the tasks of this objective in the sandbox and within its budget, call the AI providers for them, search the web and read the pages found for its research tasks, decide its plan, task list, technology choices and acceptance when the author and the critic agree, and settle results the checks left undecided. They may not delete or overwrite, push, deploy or take any other external action, nor accept executable configuration changes (such as a new dependency): those still ask you. You are asked whenever they do not agree. Budget: $25.',
      'Approval of the implementation plan',
      'The qa-reviewer does not accept the delivered work (after 2 reworks): criteria unmet',
      'The qa-reviewer does not accept the delivered work (it named no task to redo): unclear',
      'The qa-reviewer does not accept the delivered work: criteria unmet',
      'The agents did not agree after 1 revision. qa-reviewer: too vague Author (project-manager): see the revised plan',
      'The author could not revise the plan (bad JSON). Critic: too vague',
      'The agents did not agree after 2 revisions, and the last objection has no answer (the plan has not changed since it). qa-reviewer: too vague',
      'Requester reason (unverified): Decision gate: Approval of the plan and its tasks The agents did not agree after 2 revisions, and the last objection has no answer (the plan has not changed since it). qa-reviewer: too vague',
      'Covered by the autonomy mandate (apr-1): Write the export',
      'Covered by the approval of the plan and its tasks (apr-1): Write the export',
      'Agents decide for run-1',
      'The agents may run the tasks of this objective in the sandbox and within its budget, call the AI providers for them, search the web and read the pages found for its research tasks, decide its plan, task list and acceptance when the author and the critic agree, and settle results the checks left undecided. They may not delete or overwrite, push, deploy or take any other external action, nor accept executable configuration changes or the technology choices of the plan: those still ask you. You are asked whenever they do not agree. Budget: $25.',
      'Write the export\n\nRework 1: the person who accepts the work (alice) sent it back.\nAdd the CSV header\nThe previous result is in the context (task task-a): keep what is right, fix what is listed.',
      'Write the export\n\nRework 1 of 2: the qa-reviewer did not accept the delivered work.\n- header missing\nThe previous result is in the context (task task-a): keep what is right, fix what is listed.',
      'Approved by the agents (mandate apr-1 of alice) via approverd (apr-2)',
      '2 conflict(s) between implementation (claude-code) and review (codex); escalated to the human owner',
      'Implementation (claude-code) and independent review (codex) agree',
      'conflicts rejected by a human (apr-9)',
      'providers.ai.useAgentsForAnalysis is "always": a read-only agent mission executes it',
      'providers.ai.useAgentsForAnalysis is "always"; codex is available and authenticated',
      'no AI provider with an API key is configured (local model provider only: ollama): an available, authenticated agent provider is preferred (read-only mission)',
      'no AI provider with an API key is configured; codex is available and authenticated, so it runs as a read-only sandbox mission',
      'no AI provider with an API key and no usable agent provider (codex is not authenticated: not reported); trying the local model provider (ollama)',
      'mission mis-1 BUDGET_EXCEEDED: mission budget exceeded',
      'waiting for the approval of its agent run',
      'never started: replaced by mission msn-2',
      'never started: its approval was refused',
      'never started: its task is closed',
      'the agent stopped with exit code 1 before giving its result: Error: Missing optional dependency',
      'the agent was stopped by SIGKILL before giving its result (it wrote no error message)',
    ];
    expect(built.filter((s) => runtimeText(s) === s)).toEqual([]);
    expect(runtimeText('Sent back for rework (1 of 2): Write the export, Test it. The agents redo them, then the work is reviewed again.'))
      .toBe('Renvoyé pour reprise (1 sur 2) : Write the export, Test it. Les agents les refont, puis le travail est de nouveau revu.');
    expect(runtimeText('Revised: split the export task in two')).toBe('Révisé : split the export task in two');
    // A text written by a person or a model, close to a runtime shape, is kept as written.
    expect(runtimeText('Revised plan for the export')).toBe('Revised plan for the export');
    expect(runtimeText('set up the CI')).toBe('set up the CI');
  });

  it('the reason of an approval is in French, down to what approving starts', () => {
    setLanguageForTests('fr');
    const prefix = 'Requester reason (unverified): ';
    const list = 'cli (implementation); relecture (code-review) after cli';
    const covers = ' Approving also lets the agents run the 2 tasks that run as agent missions inside the sandbox and the run budget, without asking again; destructive operations, pushes and deploys still ask';
    const gate = runtimeText(`${prefix}Decision gate: Approval of the plan and its tasks. Technology choices: Node.js 24, SQLite. Approving creates 2 tasks that then run by themselves: ${list}.${covers}`);
    expect(gate).toBe('Raison du demandeur (non vérifiée) : Point de décision : Approbation du plan et de ses tâches. Choix techniques : Node.js 24, SQLite. Approuver crée 2 tâches qui s\'exécutent ensuite d\'elles-mêmes : cli (implementation); relecture (code-review) après cli. Approuver laisse aussi les agents exécuter les 2 tâches qui s\'exécutent comme missions d\'agent dans la sandbox et le budget de l\'exécution, sans redemander ; les opérations destructrices, les envois et les déploiements demandent toujours');
    // Cut at the length limit, in the middle of the last sentence.
    expect(runtimeText(`${prefix}Decision gate: Approval of the plan and its tasks. Approving creates 2 tasks that then run by themselves: ${list}. Approving also lets the agents run the 2 tasks that ru...`)).not.toContain('Approving');
    const escalated = runtimeText(`${prefix}Decision gate: Approval of the implementation plan The agents did not agree after 2 revisions, and the last objection has no answer (the plan has not changed since it). product-owner: too vague`);
    expect(escalated).toContain('Les agents ne sont pas d\'accord après 2 révisions');
    expect(escalated).not.toContain('Decision gate');
    for (const s of ['Decided by the agents: fine', 'Required to run task task-a1: Write the export', 'Agent run of "Write the export", covered by the approval of the plan and its tasks (apr-1)', 'Web research for "Write the export", covered by the autonomy mandate (apr-1)', 'Decision gate: Human acceptance of the delivered work', 'Decision gate: Human approval of the plan The agents did not agree: see the deliberation.']) {
      expect(runtimeText(prefix + s), s).not.toContain(s.slice(0, 14));
    }
  });

  it('every exemption still matches a runtime text', () => {
    const texts = new Set(found.map((f) => f.text));
    expect(Object.keys(EXEMPT).filter((t) => !texts.has(t))).toEqual([]);
  });

  it('no French runtime text has an em dash', () => {
    const dash = '\u2014';
    expect(Object.entries(RUNTIME_FR).filter(([, v]) => v.includes(dash)).map(([k]) => k)).toEqual([]);
  });

  it('the reasons the runtime sends are shown in French; a reason written by a person stays as written', () => {
    setLanguageForTests('fr');
    expect(mapMissionAction({ status: 'BLOCKED', reason: 'not covered by the mandate' }).reason).toBe('non couvert par le mandat');
    expect(mapMissionAction({ status: 'BLOCKED', reason: 'Waiting for the legal team' }).reason).toBe('Waiting for the legal team');
    setLanguageForTests('en');
    expect(mapMissionAction({ status: 'BLOCKED', reason: 'not covered by the mandate' }).reason).toBe('not covered by the mandate');
  });
});
