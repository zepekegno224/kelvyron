// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Generates docs/cli-reference.md from the CLI command table so the reference matches the code.
import { writeFileSync } from 'node:fs';
import { COMMANDS } from '../runtime/cli/commands/index.mjs';

const groups = {};
for (const [name, c] of Object.entries(COMMANDS)) (groups[c.group ?? 'General'] ??= []).push([name, c]);
const lines = ['# CLI reference', '', 'Generated from `runtime/cli/commands` by `npm run docs:cli`. Do not edit by hand.', '',
  'Global options: `--json` (machine-readable output), `--cwd DIR` (workspace), `--help`. `kelvyron help`, `kelvyron version`.', '',
  'Exit codes: 0 OK, 1 error, 2 usage, 3 validation, 4 unauthorized, 5 not found, 6 conflict, 7 provider, 8 locked, 9 integrity.', ''];
for (const [g, cmds] of Object.entries(groups)) {
  lines.push(`## ${g}`, '');
  for (const [name, c] of cmds) lines.push(`### kelvyron ${name}`, '', c.summary, '', `- Usage: \`${c.usage}\``, `- Security class: ${c.class}`, ...(c.details ? [`- ${c.details}`] : []), '');
}
writeFileSync(new URL('../docs/cli-reference.md', import.meta.url), lines.join('\n'));
console.log(`wrote ${Object.keys(COMMANDS).length} commands`);

// Agent reference from the contract files.
import { AgentRegistry } from '../runtime/agents/registry.mjs';
const reg = new AgentRegistry({ state: { get: () => null } });
const al = ['# Agent reference', '', 'Generated from the contract files in `runtime/agents/<domain>/`. Agents are inactive until a workflow or a human activates them. Custom agents: add contract JSON files (schema `schemas/agent.schema.json`) under `.kelvyron/agents/` (`.bootstrap/agents/` in a project created before the rename).', '',
  'Lifecycle: CREATED, REGISTERED, AVAILABLE, ASSIGNED, RUNNING, WAITING, REVIEW, COMPLETED, FAILED, DISABLED (transitions in `runtime/agents/registry.mjs`).', ''];
for (const c of [...reg.contracts().values()].sort((a, b) => a.domain.localeCompare(b.domain))) {
  al.push(`## ${c.name} (\`${c.id}\`, ${c.domain}, v${c.version})`, '', c.mission, '', `- Scope (task types): ${c.scope.taskTypes.join(', ')}`, `- Responsibilities: ${c.responsibilities.join('; ')}`, `- Outputs: ${c.outputs.join('; ')}`,
    `- Required capabilities: ${c.requiredCapabilities.join(', ')}`, `- Restrictions: ${c.restrictions.join('; ')}`, `- Quality criteria: ${c.qualityCriteria.join('; ')}`, `- Escalates to: ${c.escalation.to}`, `- Approval requirements: ${c.approvalRequirements.join('; ')}`, '');
}
writeFileSync(new URL('../docs/agent-reference.md', import.meta.url), al.join('\n'));
console.log('wrote agent reference');
