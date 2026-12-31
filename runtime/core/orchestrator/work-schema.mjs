// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Structured output contract for AI-executed work (analysis, planning, documents, deliverables, research).
export const EVIDENCE_LEVEL_ENUM = ['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING', 'ESTIMATE', 'ASSUMPTION', 'HYPOTHESIS', 'RECOMMENDATION', 'UNKNOWN'];
export const WORK_SCHEMA = {
  type: 'object',
  required: ['summary', 'content', 'findings', 'criteria'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    content: { type: 'string', minLength: 1 },
    findings: { type: 'array', items: { type: 'object', required: ['statement', 'level'], properties: {
      statement: { type: 'string' }, level: { enum: EVIDENCE_LEVEL_ENUM }, sourceId: { type: 'string' }, confidence: { type: 'string' }, limitations: { type: 'string' } } } },
    assumptions: { type: 'array', items: { type: 'string' } },
    recommendations: { type: 'array', items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
    researchPlan: { type: 'array', items: { type: 'string' } },
    mustFix: { type: 'array', items: { type: 'string' } },
    technologies: { type: 'array', items: { type: 'object', required: ['name', 'purpose', 'reason'], properties: {
      name: { type: 'string' }, purpose: { type: 'string' }, reason: { type: 'string' }, alternatives: { type: 'array', items: { type: 'string' } } } } },
    criteria: { type: 'array', items: { type: 'object', required: ['criterion', 'met', 'evidence'], properties: { criterion: { type: 'string' }, met: { type: 'boolean' }, evidence: { type: 'string' } } } },
  },
};

export const EVIDENCE_RULES = `Evidence rules (mandatory):
- Classify every finding with exactly one level: VERIFIED_FACT, SOURCE_SUPPORTED_FINDING, ESTIMATE, ASSUMPTION, HYPOTHESIS, RECOMMENDATION, UNKNOWN.
- VERIFIED_FACT and SOURCE_SUPPORTED_FINDING are allowed ONLY when you cite a sourceId from the SOURCES list provided. Never invent sources, URLs, statistics, market sizes, customer numbers, competitor prices, survey results, revenue figures or regulations.
- Numbers you derive or guess must be labeled ESTIMATE or ASSUMPTION and explain their basis in limitations.
- If information is missing, say UNKNOWN and add a research step to researchPlan.
- For each acceptance criterion, report met=true only if your output actually satisfies it, with concrete evidence (which section shows it).
- A criterion that applies only under a condition ("when", "if", "where") is met when the condition does not arise: report met=true and say in evidence that it did not arise (for example, no source mentions a difference). A detail a source does not give (a version, a date) is written "not stated" for that source and does not make the criterion unmet: the criterion is unmet only when your output leaves out something it could have given.
- Put findings, assumptions, recommendations, open questions and the research plan only in their own fields: KELVYRON adds them to the document, so do not repeat them as sections of content.
- Write content and summary for the readers of the deliverable: do not describe how it was produced (no mention of agents, tasks, runs, missions, prompts or yourself). A missing source is stated as a limit of the evidence.`;

// The final review of a delivery with no acceptance step: what it lists here is fixed by the agents.
export const MUST_FIX_RULES = `What must be fixed (mandatory for this review):
- List in a "mustFix" array each thing that has to change before the work is used: a part of the objective missing or wrong, a behaviour that is broken, a test the objective asked for that is missing, a statement of the documentation that is false. One entry per thing, written as an instruction the author can apply.
- Optional improvements, style remarks and unlikely edge cases are not listed there: they belong in "recommendations". An empty list means the work can be used as it is.`;

// Decisions of a plan: what the person confirms by approving it (no task can ask them later).
export const DECISION_RULES = `Decisions (mandatory for a plan):
- A person approves the plan and its tasks once, before the work starts; no task can ask them anything afterwards. Write in content a "Decisions" section listing what must be decided before the work (the audience, a length, a format, a file name or location, a version), each with the value you propose and why. The approval confirms them, and the tasks apply them.`;

/** The criteria an answer reports as not met, as issues for one more attempt (seen live: a criterion
 * the author could have met failed the task at once). */
export function unmetCriteriaIssues(json) {
  return (Array.isArray(json?.criteria) ? json.criteria : []).filter((c) => c && c.met === false && typeof c.criterion === 'string').slice(0, 8)
    .map((c) => `criterion not met: "${c.criterion.slice(0, 300)}"${typeof c.evidence === 'string' && c.evidence ? ` (${c.evidence.slice(0, 200)})` : ''}. Change the result so that it is met; if it cannot be, keep met false and say why in its evidence`);
}

// Technology choices of a plan: what the work will use or add, decided by a person with the plan
// (under a mandate too: the agents never approve them alone, see autonomy.mjs).
export const TECHNOLOGY_LIMITS = Object.freeze({ maxTechnologies: 15, maxAlternatives: 5 });
export const TECHNOLOGY_RULES = `Technology choices (mandatory for a plan):
- List in a "technologies" array every technology the work will use or add: language, runtime, framework, library, database or storage, test tool, external service. Each: {"name": "at most 100 characters", "purpose": "what it is used for", "reason": "why this one", "alternatives": ["options considered and set aside"]}. At most ${TECHNOLOGY_LIMITS.maxTechnologies}.
- Keep what the objective or the existing project already imposes, and say so in "reason". Prefer what the project already uses and the standard library over a new dependency.
- A person approves these choices with the plan, and the tasks use nothing else. An objective that needs no technology has an empty list.
- Do not repeat the list as a section of content: KELVYRON adds it to the document.`;

/** Problems with the technology choices of a plan (empty when valid or absent). */
export function technologyIssues(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return ['"technologies" must be a list'];
  if (list.length > TECHNOLOGY_LIMITS.maxTechnologies) return [`at most ${TECHNOLOGY_LIMITS.maxTechnologies} technologies (got ${list.length})`];
  const issues = [];
  const names = new Set();
  for (const [i, t] of list.entries()) {
    const at = `technology ${i + 1}`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { issues.push(`${at} is not an object`); continue; }
    if (!str(t.name, 100)) issues.push(`${at}: name is required (at most 100 characters)`);
    else if (names.has(t.name.trim().toLowerCase())) issues.push(`${at}: ${t.name} is listed twice`); else names.add(t.name.trim().toLowerCase());
    if (!str(t.purpose, 300)) issues.push(`${at}: purpose is required (at most 300 characters)`);
    if (!str(t.reason, 500)) issues.push(`${at}: reason is required (at most 500 characters)`);
    if (t.alternatives !== undefined && !(Array.isArray(t.alternatives) && t.alternatives.length <= TECHNOLOGY_LIMITS.maxAlternatives && t.alternatives.every((a) => str(a, 200)))) issues.push(`${at}: alternatives must be at most ${TECHNOLOGY_LIMITS.maxAlternatives} short texts`);
  }
  return issues;
}

/** One line per technology, for approval requests and the context of the tasks. */
export const technologyLine = (t) => `${t.name} (${t.purpose})`;

// Task breakdown (objective-delivery workflow): a "breakdown" task turns the plan into the
// tasks that do the work. The proposal travels in the usual work output (field "tasks"), is shown
// to a person at the plan-and-tasks-approval gate (breakdown-approval in 1.0.0 runs), and only then is created ("materialize" step).
export const BREAKDOWN_TYPES = Object.freeze(['analysis', 'research', 'document', 'deliverable', 'planning', 'review', 'implementation', 'code-review']);
export const BREAKDOWN_LIMITS = Object.freeze({ maxTasks: 12, maxCriteria: 8, maxFiles: 20, maxResearchUrls: 3, maxResearchQuery: 120 });
export const BREAKDOWN_RULES = `Task breakdown rules (mandatory for this task):
- Put the tasks in a "tasks" array in the JSON object, in addition to the usual fields. In "content", present the same tasks as a readable Markdown list for the person who approves them.
- 1 to ${BREAKDOWN_LIMITS.maxTasks} tasks that together deliver the plan, each with criteria that can be checked.
- As few tasks as the work needs: each one is a separate agent session that reads the project again and whose result is tested again, which costs the person minutes and money (seen live: a small command took three writing tasks and 40 minutes). A change to one project that one agent can make in one session is ONE implementation task, with its code, its tests and its documentation (command line and web pages alike), followed by one code-review. Split only when parts are large and independent, or of another nature (research, a written document).
- Each task: {"key": "lowercase-hyphenated-id", "title": "at most 200 characters", "type": one of ${BREAKDOWN_TYPES.join(', ')}, "objective": "what must be produced, at most 2000 characters: refer to the decisions of the plan by their number instead of copying them", "acceptanceCriteria": ["1 to ${BREAKDOWN_LIMITS.maxCriteria} checkable criteria, each at most 500 characters"], "dependsOn": ["keys of tasks that must finish first"], "files": ["relative paths it may change, for implementation tasks"], "agent": "optional preferred agent id"}.
- A "research" task may add "research": {"urls": ["up to ${BREAKDOWN_LIMITS.maxResearchUrls} https addresses of the pages to read first"], "query": "a short web search query, at most ${BREAKDOWN_LIMITS.maxResearchQuery} characters, in the language of the pages to find (for example English for English documentation)"}. KELVYRON reads those pages and runs that search before the task, within its page budget; give each research task the pages and the query of its own topic. When the agents decide under the autonomy mandate, research reads without asking only the sites of the pages the tasks name: name a page of every site the research may use (another site waits for the person).
- No task waits for an answer from the person: they approve the plan and its tasks once, before the work starts, and a planning, analysis, research or document task cannot ask them anything. What must be decided (the audience, a length, a file name or location, a version) is written in the plan as a decision with a proposed default, which that approval confirms, and the tasks apply it.
- A review reports what it found and corrects what it can in its own result; it does not decide whether the tasks after it run (no go or no-go task, no criterion that waits for a verdict): they always run, and the acceptance of the delivered work decides. A task that writes or uses a text depends on the task that produces that text, not only on its review.
- The acceptance criteria of a task must all be possible together: do not ask one task for an unchanged copy of a text and for a change to that text; put the change in the task that writes the text.
- Only "research" tasks read the web: KELVYRON fetches their pages before they run. Every other type works only from the project and the results of the tasks it depends on, so a task that must consult a web page, check a fact online or find the current version of something is a "research" task (with its "research" hints), and the tasks that use its findings depend on it.
- Use "implementation" for any change to files of the project (code, tests, configuration, and documentation kept in the project such as README.md or docs/) and "code-review" to review such a change (its criteria ask for limit values to be tried and for the decisions of the plan to be questioned, not only for the code to follow them). The other types run read-only: they cannot write or change a file, nor run the project; use them for written work delivered as a document.
- A "code-review" runs read-only: it cannot create a file or a temporary directory, start a server or use a browser. Its criteria only ask for what reading the code and running commands that write nothing can show. A check that needs to write, serve or browse is a test that the implementation task writes, asked for in the form \`<command>\` passes: KELVYRON runs it before the review and gives it the result.
- Ask only for criteria the agent of the task can meet: it runs no shell script or shell line (no pipe, no chain of printf or echo), it runs tests and Node scripts. That an example of the documentation works is shown by a test or a script that runs the program, not by typing the shell line.
- KELVYRON checks two kinds of criteria itself, so write them exactly in these English forms, whatever the language of the project: \`<command>\` passes (for example \`node --test\` passes: KELVYRON runs it in a sandbox on a copy of the project) and <path> contains "<text>". Use them for tests and required content instead of asking the agent to prove an exit code or a file content.
- No circular dependencies; dependsOn only names keys of this list. Independent tasks have no dependency between them, so they can run in parallel.
- Do not include deployment, publication, payment or any external action: those stay with the person.`;

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Problems with the research hints of a proposed task ("research": {urls, query}). */
export function researchHintIssues(r, type) {
  if (type !== 'research') return ['"research" is only for research tasks'];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['"research" must be an object with "urls" and/or "query"'];
  const out = [];
  const extra = Object.keys(r).filter((k) => !['urls', 'query'].includes(k));
  if (extra.length) out.push(`"research" only takes "urls" and "query" (not ${extra.join(', ')})`);
  if (r.urls !== undefined) {
    const ok = Array.isArray(r.urls) && r.urls.length <= BREAKDOWN_LIMITS.maxResearchUrls && r.urls.every((u) => {
      if (typeof u !== 'string' || u.length > 500) return false;
      try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) && !x.username && !x.password; } catch { return false; }
    });
    if (!ok) out.push(`"research.urls" must be at most ${BREAKDOWN_LIMITS.maxResearchUrls} http(s) addresses`);
  }
  if (r.query !== undefined && !(str(r.query, BREAKDOWN_LIMITS.maxResearchQuery) && !/[\r\n]/.test(r.query))) out.push(`"research.query" must be one line of at most ${BREAKDOWN_LIMITS.maxResearchQuery} characters`);
  return out;
}
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/**
 * Problems with a proposed breakdown (empty when valid). match(type, preferred) returns the agents
 * scoped for a type (registry.match); a type nobody can execute is refused here, before approval.
 */
export function breakdownIssues(tasks, { match } = {}) {
  if (!Array.isArray(tasks) || !tasks.length) return ['"tasks" must list at least one task'];
  if (tasks.length > BREAKDOWN_LIMITS.maxTasks) return [`at most ${BREAKDOWN_LIMITS.maxTasks} tasks (got ${tasks.length})`];
  const issues = [];
  const keys = new Set();
  for (const [i, t] of tasks.entries()) {
    const at = `task ${i + 1}`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { issues.push(`${at} is not an object`); continue; }
    if (!(typeof t.key === 'string' && KEY_RE.test(t.key))) issues.push(`${at}: key must be lowercase-hyphenated (a-z, 0-9, -)`);
    else if (keys.has(t.key)) issues.push(`${at}: duplicate key ${t.key}`); else keys.add(t.key);
    if (!str(t.title, 200)) issues.push(`${at}: title is required (at most 200 characters)`);
    if (!BREAKDOWN_TYPES.includes(t.type)) issues.push(`${at}: type must be one of ${BREAKDOWN_TYPES.join(', ')}`);
    else if (match && !match(t.type, typeof t.agent === 'string' ? t.agent : undefined).length) issues.push(`${at}: no agent can execute "${t.type}" tasks`);
    if (t.objective !== undefined && !str(t.objective, 2000)) issues.push(`${at}: objective must be text of at most 2000 characters`);
    const crit = t.acceptanceCriteria;
    if (!Array.isArray(crit) || !crit.length || crit.length > BREAKDOWN_LIMITS.maxCriteria || !crit.every((c) => str(c, 500))) issues.push(`${at}: 1 to ${BREAKDOWN_LIMITS.maxCriteria} acceptance criteria (text)`);
    if (t.dependsOn !== undefined && !(Array.isArray(t.dependsOn) && t.dependsOn.every((d) => typeof d === 'string'))) issues.push(`${at}: dependsOn must list task keys`);
    if (t.files !== undefined) {
      const ok = Array.isArray(t.files) && t.files.length <= BREAKDOWN_LIMITS.maxFiles && t.files.every((f) => str(f, 300) && !f.startsWith('/') && !f.startsWith('~') && !/(^|[\\/])\.\.([\\/]|$)/.test(f) && !/[\0\r\n]/.test(f));
      if (!ok) issues.push(`${at}: files must be at most ${BREAKDOWN_LIMITS.maxFiles} relative paths inside the project`);
      // Only implementation tasks change files; any other type runs read-only and would fail its criteria.
      else if (t.files.length && t.type !== 'implementation') issues.push(`${at}: only "implementation" tasks change files; a "${t.type}" task runs read-only (use "implementation" to write ${t.files.slice(0, 3).join(', ')})`);
    }
    if (t.agent !== undefined && !(typeof t.agent === 'string' && KEY_RE.test(t.agent))) issues.push(`${at}: agent must be an agent id`);
    if (t.research !== undefined) issues.push(...researchHintIssues(t.research, t.type).map((m) => `${at}: ${m}`));
  }
  if (issues.length) return issues;
  for (const t of tasks) for (const d of t.dependsOn ?? []) if (!keys.has(d)) issues.push(`${t.key} depends on unknown task ${d}`);
  for (const t of tasks) if ((t.dependsOn ?? []).includes(t.key)) issues.push(`${t.key} depends on itself`);
  if (issues.length) return issues;
  // Cycles: repeatedly remove tasks whose dependencies are all removed.
  const left = new Map(tasks.map((t) => [t.key, new Set(t.dependsOn ?? [])]));
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, deps] of left) if ([...deps].every((d) => !left.has(d))) { left.delete(k); changed = true; }
  }
  if (left.size) issues.push(`circular dependencies between ${[...left.keys()].join(', ')}`);
  return issues;
}
