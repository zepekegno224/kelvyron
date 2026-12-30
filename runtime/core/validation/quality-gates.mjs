// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Quality gates. Gates come from configuration (qualityGates.gates) and from the task itself.
// A task whose mandatory gates do not PASS cannot be COMPLETED (enforced by the Task Engine)
// unless a human records an exception through a trusted approval.
export function gatesForTask(task, config = {}, profile = null) {
  const configured = config.qualityGates?.gates ?? [];
  const kinds = new Set(profile?.classification?.types ?? []);
  const gates = configured.filter((g) => !g.appliesTo || g.appliesTo.some((a) => kinds.has(a) || a === task.type || a === task.mode));
  const checks = gates.map((g) => ({ method: g.method ?? 'command', mandatory: g.mandatory !== false, gateId: g.id, ...g }));
  // R-1: the task's declared test command is run by KELVYRON itself, inside the
  // validation sandbox on a disposable copy of the workspace, before the agent-reported criteria
  // are evaluated (INDEPENDENTLY_VERIFIED). It never runs on the host (fail closed without sandbox).
  const testCommand = typeof task.validation?.testCommand === 'string' && task.validation.testCommand.trim() ? task.validation.testCommand.trim() : null;
  if (testCommand) checks.push({ method: 'command', command: testCommand, writable: 'copy', mandatory: true, gateId: 'task:test-command', verification: 'INDEPENDENTLY_VERIFIED' });
  checks.push({ method: 'acceptance', criteria: task.acceptanceCriteria, mandatory: true, gateId: 'acceptance-criteria', ...(testCommand ? { independentGate: 'task:test-command' } : {}) });
  checks.push({ method: 'secrets', mandatory: true, gateId: 'no-secrets' });
  // M2: criteria of the form "<path> exists" are verified by KELVYRON itself, not taken from the
  // agent's report (INDEPENDENTLY_VERIFIED).
  const paths = (task.acceptanceCriteria ?? []).map(criterionPath).filter(Boolean);
  if (paths.length) checks.push({ method: 'files', paths, root: task.inputs?.workdir ?? '.', mandatory: true, gateId: 'criteria:files-exist', verification: 'INDEPENDENTLY_VERIFIED' });
  // Criteria KELVYRON can check itself, also verified independently:
  //   <path> contains "<text>"      the file holds that text (read by KELVYRON, never echoed);
  //   `<command>` passes            the command exits 0, run like the test command: in the
  //                                 validation sandbox on a disposable copy, never on the host.
  (task.acceptanceCriteria ?? []).forEach((c, i) => {
    const has = criterionContains(c);
    if (has) checks.push({ method: 'contains', path: has.path, text: has.text, root: task.inputs?.workdir ?? '.', mandatory: true, gateId: `criteria:contains:${i + 1}`, verification: 'INDEPENDENTLY_VERIFIED' });
    const cmd = criterionCommand(c);
    if (cmd) checks.push({ method: 'command', command: cmd, writable: 'copy', mandatory: true, gateId: `criteria:command:${i + 1}`, verification: 'INDEPENDENTLY_VERIFIED' });
  });
  for (const req of task.validation?.requirements ?? []) checks.push({ mandatory: true, gateId: `task:${req.method}`, ...req });
  return checks;
}

const safePath = (p) => Boolean(p) && !p.startsWith('/') && !p.split('/').includes('..');

/** "<path> exists", else null. */
export function criterionPath(criterion) {
  const path = /^\s*([\w@./-]+\.[\w-]+|[\w@./-]+\/)\s+exists\s*$/i.exec(criterion)?.[1];
  return path && !path.includes('..') && !path.startsWith('/') ? path : null;
}

/** "<path> contains "<text>"" (quotes, single quotes or backticks around the text), else null. */
export function criterionContains(criterion) {
  const m = /^\s*`?([\w@./-]+)`?\s+contains\s+(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)\s*\.?\s*$/i.exec(String(criterion ?? ''));
  if (!m || !safePath(m[1])) return null;
  return { path: m[1], text: m[2] ?? m[3] ?? m[4] };
}

/** "`<command>` passes" (or succeeds, or exits 0; optionally "the command" or "running" before), else null. */
export function criterionCommand(criterion) {
  const m = /^\s*(?:(?:the\s+)?command\s+|running\s+)?`([^`\n]{1,500})`\s+(?:passes|succeeds|exits\s+(?:with\s+)?(?:code\s+)?0)\s*\.?\s*$/i.exec(String(criterion ?? ''));
  return m && m[1].trim() ? m[1].trim() : null;
}

/**
 * The commands KELVYRON runs before a code review, so the reviewer gets test results it could not
 * produce itself (a review runs read-only: tests that write files fail there). Taken from the review
 * task and the tasks it reviews: their test command and their "`<command>` passes" criteria; when
 * none is declared, the test commands detected in the project. The type check detected in the
 * project is added to either. At most `max`, without duplicates.
 */
export function reviewTestCommands(task, reviewed = [], profile = null, { max = 3 } = {}) {
  const out = [];
  const add = (c) => { const s = typeof c === 'string' ? c.trim() : ''; if (s && s.length <= 500 && !out.includes(s)) out.push(s); };
  for (const t of [task, ...reviewed]) {
    add(t?.validation?.testCommand);
    for (const c of t?.acceptanceCriteria ?? []) add(criterionCommand(c));
  }
  if (!out.length) for (const c of profile?.stack?.testCommands ?? []) add(c?.name);
  for (const c of profile?.stack?.typecheckCommands ?? []) add(c?.name);
  return out.slice(0, max);
}
