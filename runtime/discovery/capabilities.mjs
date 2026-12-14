// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Capability Registry. A capability is what the environment can actually do. Availability is
// verified by executing a harmless version probe where possible; a configuration file mentioning a
// tool only makes a capability DETECTED, never VERIFIED.
import { spawnSync } from 'node:child_process';
import { classify } from '../security/classification.mjs';

const PROBES = [
  { id: 'git', bin: 'git', description: 'Git operations', operations: ['git.status', 'git.diff', 'git.log', 'git.worktree.add'], requiredBy: [] },
  { id: 'node', bin: 'node', description: 'Node.js execution', operations: ['shell.exec'], requiredBy: ['Node.js'] },
  { id: 'npm', bin: 'npm', description: 'npm package management', operations: ['shell.exec'], requiredBy: ['npm'] },
  { id: 'php', bin: 'php', description: 'PHP execution', operations: ['shell.exec'], requiredBy: ['PHP'] },
  { id: 'composer', bin: 'composer', description: 'Composer package management', operations: ['shell.exec'], requiredBy: ['Composer'] },
  { id: 'python', bin: 'python3', description: 'Python execution', operations: ['shell.exec'], requiredBy: ['Python'] },
  { id: 'go', bin: 'go', args: ['version'], description: 'Go toolchain', operations: ['shell.exec'], requiredBy: ['Go'] },
  { id: 'cargo', bin: 'cargo', description: 'Rust toolchain', operations: ['shell.exec'], requiredBy: ['Rust'] },
  { id: 'java', bin: 'java', args: ['-version'], description: 'Java runtime', operations: ['shell.exec'], requiredBy: ['JVM'] },
  { id: 'ruby', bin: 'ruby', description: 'Ruby runtime', operations: ['shell.exec'], requiredBy: ['Ruby'] },
  { id: 'docker', bin: 'docker', description: 'Docker operations', operations: ['container.restart', 'container.stop'], requiredBy: ['Docker', 'Docker Compose'] },
  { id: 'terraform', bin: 'terraform', args: ['version'], description: 'Terraform', operations: ['infra.change'], requiredBy: ['Terraform'] },
  { id: 'kubectl', bin: 'kubectl', args: ['version', '--client'], description: 'Kubernetes CLI', operations: ['infra.change'], requiredBy: ['Kubernetes'] },
];

export function probe(bin, args = ['--version']) {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 8000 });
  if (r.error) return { status: 'UNAVAILABLE', detail: r.error.code };
  if (r.status !== 0) return { status: 'UNKNOWN', detail: `exit ${r.status}` };
  return { status: 'VERIFIED', detail: (r.stdout || r.stderr).trim().split('\n')[0].slice(0, 120) };
}

const strongest = (ops) => {
  const order = ['READ_ONLY', 'LOCAL_WRITE', 'SENSITIVE', 'EXTERNAL', 'DESTRUCTIVE'];
  return ops.map(classify).sort((a, b) => order.indexOf(b) - order.indexOf(a))[0] ?? 'READ_ONLY';
};

export function buildCapabilities({ stack, aiProviders = [], agentProviders = [], probeTools = true }) {
  const mentioned = new Set(Object.values(stack).flat().map((x) => x.name));
  const caps = [];
  for (const p of PROBES) {
    const relevant = p.id === 'git' || p.requiredBy.some((r) => [...mentioned].some((m) => m.startsWith(r)));
    if (!relevant) continue;
    const res = probeTools ? probe(p.bin, p.args) : { status: 'UNKNOWN', detail: 'probing disabled' };
    caps.push({
      id: p.id, description: p.description, source: p.id === 'git' ? 'environment' : `stack: ${p.requiredBy.filter((r) => [...mentioned].some((m) => m.startsWith(r))).join(', ')}`,
      detectionMethod: `${p.bin} ${(p.args ?? ['--version']).join(' ')}`, verification: res.status, detail: res.detail,
      requirements: [p.bin], restrictions: p.operations.some((o) => classify(o) !== 'READ_ONLY' && classify(o) !== 'LOCAL_WRITE') ? ['protected operations require approval'] : [],
      operations: p.operations, securityClass: strongest(p.operations), dependencies: [],
    });
  }
  const tests = [...(stack.testFrameworks ?? []), ...(stack.testCommands ?? [])];
  if (tests.length) {
    const runtimeOk = caps.some((c) => ['node', 'php', 'python', 'go', 'cargo', 'java', 'ruby'].includes(c.id) && c.verification === 'VERIFIED');
    caps.push({ id: 'test-execution', description: `Test execution (${tests.map((t) => t.name).join(', ')})`, source: tests.flatMap((t) => t.evidence).slice(0, 3).join('; '),
      detectionMethod: 'test framework configuration + runtime probe', verification: runtimeOk ? 'DETECTED' : 'UNKNOWN', detail: 'tests were not executed during discovery',
      requirements: ['language runtime', 'installed dependencies'], restrictions: [], operations: ['shell.exec'], securityClass: 'LOCAL_WRITE', dependencies: [] });
  }
  if ((stack.ci ?? []).length) caps.push({ id: 'ci-cd', description: `CI/CD definitions (${stack.ci.map((c) => c.name).join(', ')})`, source: stack.ci.flatMap((c) => c.evidence).join('; '), detectionMethod: 'configuration files', verification: 'DETECTED', detail: 'pipelines not executed', requirements: [], restrictions: ['triggering pipelines is EXTERNAL'], operations: ['deploy'], securityClass: 'EXTERNAL', dependencies: [] });
  if ((stack.deployment ?? []).length) caps.push({ id: 'deployment', description: `Deployment configuration (${stack.deployment.map((c) => c.name).join(', ')})`, source: stack.deployment.flatMap((c) => c.evidence).join('; '), detectionMethod: 'configuration files', verification: 'DETECTED', detail: 'deployment never executed during discovery', requirements: [], restrictions: ['requires explicit approval'], operations: ['deploy', 'production.activate'], securityClass: 'EXTERNAL', dependencies: [] });
  for (const a of aiProviders) caps.push({ id: `ai:${a.id}`, description: `AI model access via ${a.id}`, source: 'provider configuration', detectionMethod: 'provider health check', verification: a.health?.status === 'HEALTHY' ? 'VERIFIED' : a.configured ? 'UNKNOWN' : 'UNAVAILABLE', detail: a.health?.detail ?? '', requirements: [], restrictions: a.remote ? ['remote calls are EXTERNAL'] : [], operations: [a.remote ? 'ai.invoke.remote' : 'ai.invoke.local'], securityClass: a.remote ? 'EXTERNAL' : 'LOCAL_WRITE', dependencies: [] });
  for (const a of agentProviders) caps.push({ id: `agent:${a.id}`, description: `Agent execution via ${a.id}`, source: 'command probe', detectionMethod: `${a.id} --version`, verification: a.available ? 'VERIFIED' : 'UNAVAILABLE', detail: a.detail ?? '', requirements: [], restrictions: ['missions require agent.execute approval'], operations: ['agent.execute'], securityClass: 'SENSITIVE', dependencies: [] });
  return caps;
}
