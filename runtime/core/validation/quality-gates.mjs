// Quality gates. Gates come from configuration (qualityGates.gates) and from the task itself.
// A task whose mandatory gates do not PASS cannot be COMPLETED (enforced by the Task Engine)
// unless a human records an exception through a trusted approval.
export function gatesForTask(task, config = {}, profile = null) {
  const configured = config.qualityGates?.gates ?? [];
  const kinds = new Set(profile?.classification?.types ?? []);
  const gates = configured.filter((g) => !g.appliesTo || g.appliesTo.some((a) => kinds.has(a) || a === task.type || a === task.mode));
  const checks = gates.map((g) => ({ method: g.method ?? 'command', mandatory: g.mandatory !== false, gateId: g.id, ...g }));
  // Cycle 2.14 (R-1): the task's declared test command is run by Bootstrap itself, inside the
  // validation sandbox on a disposable copy of the workspace, before the agent-reported criteria
  // are evaluated (INDEPENDENTLY_VERIFIED). It never runs on the host (fail closed without sandbox).
  const testCommand = typeof task.validation?.testCommand === 'string' && task.validation.testCommand.trim() ? task.validation.testCommand.trim() : null;
  if (testCommand) checks.push({ method: 'command', command: testCommand, writable: 'copy', mandatory: true, gateId: 'task:test-command', verification: 'INDEPENDENTLY_VERIFIED' });
  checks.push({ method: 'acceptance', criteria: task.acceptanceCriteria, mandatory: true, gateId: 'acceptance-criteria', ...(testCommand ? { independentGate: 'task:test-command' } : {}) });
  checks.push({ method: 'secrets', mandatory: true, gateId: 'no-secrets' });
  // M2: criteria of the form "<path> exists" are verified by Bootstrap itself, not taken from the
  // agent's report (INDEPENDENTLY_VERIFIED).
  const paths = (task.acceptanceCriteria ?? []).map((c) => /^\s*([\w@./-]+\.[\w-]+|[\w@./-]+\/)\s+exists\s*$/i.exec(c)?.[1]).filter((p) => p && !p.includes('..') && !p.startsWith('/'));
  if (paths.length) checks.push({ method: 'files', paths, root: task.inputs?.workdir ?? '.', mandatory: true, gateId: 'criteria:files-exist', verification: 'INDEPENDENTLY_VERIFIED' });
  for (const req of task.validation?.requirements ?? []) checks.push({ mandatory: true, gateId: `task:${req.method}`, ...req });
  return checks;
}
