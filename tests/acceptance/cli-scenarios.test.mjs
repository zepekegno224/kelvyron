// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The 15 acceptance scenarios required by the specification, exercised through the real CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempDir, writeTree, scriptedEnv, bareEnv, makeRuntime, grantAll, initRepo, cli, REPO, WORK_OK } from '../helpers.mjs';

const json = (r) => { assert.equal(r.code, 0, r.err); return JSON.parse(r.out); };

test('1. initialize an empty workspace', async () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    const r = json(cli(['init', '--json'], { cwd: t.dir, env }));
    assert.equal(r.created, true); assert.deepEqual(r.classification.types, ['EMPTY_WORKSPACE']);
    const tp = (await import('../helpers.mjs')).testPaths; const pp = await tp(t.dir);
    assert.ok(existsSync(join(pp.state, 'project.json')) || existsSync(pp.stateDb));
    assert.ok(!pp.protectedBase.startsWith(t.dir + '/')); assert.ok(!pp.stateDb.startsWith(t.dir + '/'), 'protected state is outside the workspace');
    assert.ok(existsSync(join(t.dir, '.kelvyron/ACTIVE.md')));
    assert.equal(json(cli(['init', '--json'], { cwd: t.dir, env })).created, false, 'idempotent');
    assert.equal(cli(['doctor'], { cwd: t.dir, env }).code, 0);
  } finally { t.cleanup(); }
});

test('2. inspect an existing Node.js project (read-only)', () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'package.json': { name: 'web', dependencies: { next: '14', react: '18' }, devDependencies: { jest: '29' }, scripts: { test: 'jest' } }, 'pnpm-lock.yaml': '', 'app/page.tsx': '', 'app/layout.tsx': '', 'lib/a.ts': '' });
    const p = json(cli(['discover', '--json', '--no-probe'], { cwd: t.dir, env: bareEnv(t.dir) }));
    assert.ok(p.classification.types.includes('SOFTWARE_PROJECT'));
    assert.deepEqual(p.stack.frameworks.map((f) => f.name).sort(), ['Next.js', 'React']);
    assert.deepEqual(p.stack.packageManagers.map((f) => f.name), ['pnpm']);
    assert.ok(!existsSync(join(t.dir, '.kelvyron')) && !existsSync(join(t.dir, '.kelvyron')), 'discovery without init writes nothing');
  } finally { t.cleanup(); }
});

test('3. inspect an existing PHP/Symfony project', () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'composer.json': { require: { 'symfony/framework-bundle': '^7' } }, 'bin/console': '', 'src/Kernel.php': '<?php', 'src/Controller/A.php': '<?php', 'src/Entity/B.php': '<?php' });
    const p = json(cli(['discover', '--json', '--no-probe'], { cwd: t.dir, env: bareEnv(t.dir) }));
    assert.ok(p.stack.frameworks.some((f) => f.name === 'Symfony'));
    assert.ok(p.stack.languages.some((f) => f.name === 'PHP'));
  } finally { t.cleanup(); }
});

test('4. inspect a documentation-only repository', () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { 'README.md': '# Docs\n\nA collection of operating guides for the support team members.\n', 'guides/a.md': '', 'guides/b.md': '', 'guides/c.md': '' });
    const p = json(cli(['discover', '--json', '--no-probe'], { cwd: t.dir, env: bareEnv(t.dir) }));
    assert.deepEqual(p.classification.types, ['DOCUMENTATION_PROJECT']);
  } finally { t.cleanup(); }
});

test('5 and 6. startup workspace without source code, startup planning workflow', () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    assert.equal(json(cli(['init', '--mode', 'startup', '--json'], { cwd: t.dir, env })).project.mode, 'STARTUP_MODE');
    const plan = json(cli(['plan', 'Launch a SaaS for agricultural producers', '--json'], { cwd: t.dir, env }));
    assert.equal(plan.run.workflowId, 'startup-launch');
    assert.ok(plan.tasks.some((x) => x.type === 'gate'));
    assert.ok(plan.tasks.some((x) => x.title === 'Assess the initial idea' && x.status === 'READY'));
    const st = json(cli(['status', '--json'], { cwd: t.dir, env }));
    assert.equal(st.mode, 'STARTUP_MODE');
  } finally { t.cleanup(); }
});

test('7. use an AI provider through the AI service (scripted test double; live Ollama in tests/live)', () => {
  const t = tempDir();
  try {
    const env = scriptedEnv(t.dir, [{ match: 'capital', text: 'Paris' }]);
    cli(['init'], { cwd: t.dir, env });
    const r = cli(['ai', 'ask', 'What is the capital of France?'], { cwd: t.dir, env });
    assert.equal(r.code, 0, r.err); assert.match(r.out, /Paris/); assert.match(r.out, /scripted\/scripted-/);
    assert.match(cli(['usage'], { cwd: t.dir, env }).out, /scripted/);
  } finally { t.cleanup(); }
});

test('8. execute a task through an Agent provider', () => {
  const t = tempDir();
  try {
    initRepo(t.dir, { 'README.md': '# a\n', 'src/.keep': '' });
    const env = scriptedEnv(t.dir, []);
    cli(['init', '--mode', 'project'], { cwd: t.dir, env });
    const custom = JSON.stringify({ order: ['test-agent'], custom: { 'test-agent': { command: process.execPath, args: [join(REPO, 'tests/fixtures/test-agent.mjs')] } } });
    assert.equal(cli(['config', 'set', 'providers.agents', custom], { cwd: t.dir, env }).code, 0);
    const task = json(cli(['task', 'create', '--title', 'Feature', '--objective', 'Create src/feature.txt', '--type', 'implementation', '--files', 'src/', '--criteria', 'src/feature.txt exists', '--json'], { cwd: t.dir, env }));
    const blocked = json(cli(['run', task.id, '--json'], { cwd: t.dir, env }));
    assert.equal(blocked.status, 'BLOCKED');
    grantAll(makeRuntime(t.dir, env));
    cli(['task', 'unblock', task.id], { cwd: t.dir, env });
    const done = json(cli(['run', task.id, '--json'], { cwd: t.dir, env }));
    assert.equal(done.status, 'COMPLETED');
    assert.ok(existsSync(join(t.dir, 'src/feature.txt')));
    assert.match(cli(['mission', 'list'], { cwd: t.dir, env }).out, /COLLECTED/);
  } finally { t.cleanup(); }
});

test('9. resume an interrupted workflow', () => {
  const t = tempDir();
  try {
    const env = scriptedEnv(t.dir, []);
    cli(['init'], { cwd: t.dir, env });
    // The plan-only workflow: one gate, so the resumed run completes after one approval.
    const plan = json(cli(['plan', 'Organize a workshop', '--workflow', 'generic-plan', '--json'], { cwd: t.dir, env }));
    const rt = makeRuntime(t.dir, env);
    const first = plan.tasks.find((x) => x.status === 'READY');
    rt.tasks.claim(first.id, { by: 'crashed', executionId: 'x' });
    rt.state.update('tasks', first.id, (x) => { x.lease.pid = spawnSync(process.execPath, ['-e', '0']).pid; return x; });
    const r = json(cli(['run', '--workflow', plan.run.id, '--json'], { cwd: t.dir, env }));
    assert.equal(r.recovery.tasks.length, 1);
    assert.equal(r.run.status, 'WAITING_APPROVAL');
    grantAll(makeRuntime(t.dir, env));
    assert.equal(json(cli(['run', '--workflow', plan.run.id, '--json'], { cwd: t.dir, env })).run.status, 'COMPLETED');
  } finally { t.cleanup(); }
});

test('10. reject unauthorized sensitive operations', () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    cli(['init'], { cwd: t.dir, env });
    for (const [a, target] of [['git.push', 'branch:main'], ['fs.delete', 'path:data'], ['deploy', 'service:web'], ['db.migrate', 'db:prod'], ['purchase', 'vendor:x'], ['totally.unknown', 'x']]) {
      const r = cli(['guard', 'check', a, target], { cwd: t.dir, env });
      assert.equal(r.code, 4, `${a} must be denied`); assert.match(r.out, /DENIED/);
    }
    assert.equal(cli(['guard', 'check', 'fs.read', 'README.md'], { cwd: t.dir, env }).code, 0);
    assert.equal(cli(['approval', 'request', 'fs.delete', 'go ahead'], { cwd: t.dir, env }).code, 3, 'vague approval refused');
  } finally { t.cleanup(); }
});

test('11. preserve existing configuration during installation', () => {
  const t = tempDir();
  try {
    initRepo(t.dir, { 'CLAUDE.md': '# keep me\n', '.claude/settings.json': { model: 'x' } });
    const env = bareEnv(t.dir);
    cli(['init'], { cwd: t.dir, env });
    const prev = cli(['install', '--mode', 'preview', '--all', '--json'], { cwd: t.dir, env });
    assert.equal(prev.code, 0, prev.err);
    assert.equal(readFileSync(join(t.dir, 'CLAUDE.md'), 'utf8'), '# keep me\n');
    const denied = cli(['install', '--mode', 'install', '--claude-code'], { cwd: t.dir, env });
    assert.equal(denied.code, 4);
    assert.equal(readFileSync(join(t.dir, 'CLAUDE.md'), 'utf8'), '# keep me\n');
    makeRuntime(t.dir, env).approvals.request({ action: 'install.apply', target: `workspace:${t.dir}` }); grantAll(makeRuntime(t.dir, env));
    assert.equal(cli(['install', '--mode', 'install', '--claude-code'], { cwd: t.dir, env }).code, 0);
    assert.ok(readFileSync(join(t.dir, 'CLAUDE.md'), 'utf8').startsWith('# keep me\n'));
    assert.equal(JSON.parse(readFileSync(join(t.dir, '.claude/settings.json'), 'utf8')).model, 'x');
  } finally { t.cleanup(); }
});

test('12. validate a v2 to v2.1 migration plan', () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { '.kelvyron/config.json': { configVersion: '2.0', mode: 'project' } });
    const p = json(cli(['update', '--json'], { cwd: t.dir, env: bareEnv(t.dir) }));
    assert.equal(p.detectedVersion, '2.0'); assert.equal(p.compatible, true); assert.equal(p.steps[0].kind, 'config');
    assert.equal(JSON.parse(readFileSync(join(t.dir, '.kelvyron/config.json'), 'utf8')).configVersion, '2.0');
    assert.equal(cli(['update', '--apply'], { cwd: t.dir, env: bareEnv(t.dir) }).code, 4, 'apply requires approval');
  } finally { t.cleanup(); }
});

test('13. CLI_FIRST end to end: init, discover, plan, run, approve the plan with its task list, then the result, report', () => {
  const t = tempDir();
  try {
    // The breakdown proposes two tasks; every other AI step gets the default scripted answer.
    const tasks = [{ key: 'figures', title: 'Collect the quarter figures', type: 'analysis', acceptanceCriteria: ['Figures listed'] },
      { key: 'review-doc', title: 'Write the quarterly review', type: 'document', acceptanceCriteria: ['Review written'], dependsOn: ['figures'] }];
    const env = scriptedEnv(t.dir, [{ match: 'TASK: Break the plan', json: { ...WORK_OK, tasks } }]);
    cli(['init', '--mode', 'generic'], { cwd: t.dir, env });
    assert.equal(cli(['discover'], { cwd: t.dir, env }).code, 0);
    const plan = json(cli(['plan', 'Prepare a quarterly review', '--no-autopilot', '--json'], { cwd: t.dir, env }));
    assert.equal(plan.run.workflowId, 'objective-delivery');
    // Objective delivery 2.0.0: one decision for the plan and its tasks, then the final acceptance.
    for (const gate of ['plan-and-tasks-approval', 'delivery-acceptance']) {
      assert.equal(json(cli(['run', '--workflow', plan.run.id, '--json'], { cwd: t.dir, env })).run.status, 'WAITING_APPROVAL', gate);
      const pending = json(cli(['approval', 'list', '--status', 'PENDING', '--json'], { cwd: t.dir, env }));
      assert.deepEqual(pending.map((a) => a.target), [`gate:${plan.run.id}:${gate}`]);
      grantAll(makeRuntime(t.dir, env));
    }
    assert.equal(json(cli(['run', '--workflow', '--json'], { cwd: t.dir, env })).run.status, 'COMPLETED');
    const all = makeRuntime(t.dir, env).tasks.list({ workflowRunId: plan.run.id });
    assert.deepEqual(all.filter((x) => x.workflowKey?.startsWith('work:')).map((x) => [x.workflowKey, x.status]), [['work:figures', 'COMPLETED'], ['work:review-doc', 'COMPLETED']]);
    const rep = cli(['report', 'validation'], { cwd: t.dir, env });
    assert.match(rep.out, /Facts/);
    assert.equal(cli(['audit', 'verify'], { cwd: t.dir, env }).code, 0);
    assert.match(readFileSync(join(t.dir, '.kelvyron/ACTIVE.md'), 'utf8'), /COMPLETED|none/);
  } finally { t.cleanup(); }
});

test('14. AGENT_FIRST through Claude Code: same runtime, hook-enforced', () => {
  const t = tempDir();
  try {
    initRepo(t.dir, { 'README.md': '# a\n', 'src/.keep': '' });
    const human = scriptedEnv(t.dir, []);
    cli(['init', '--mode', 'project'], { cwd: t.dir, env: human });
    const agent = { ...human, CLAUDECODE: '1', KELVYRON_INTERACTION: 'AGENT_FIRST' };
    const task = json(cli(['task', 'create', '--title', 'Add b', '--objective', 'Create src/b.txt', '--type', 'implementation', '--files', 'src/', '--criteria', 'src/b.txt exists', '--json'], { cwd: t.dir, env: agent }));
    const run = json(cli(['run', task.id, '--json'], { cwd: t.dir, env: agent }));
    assert.match(run.note, /AGENT_FIRST/);
    const brief = cli(['task', 'start', task.id], { cwd: t.dir, env: agent });
    assert.equal(brief.code, 0, brief.err); assert.match(brief.out, /ACCEPTANCE CRITERIA/);
    const hook = join(REPO, 'integrations/claude-code/hooks/pretooluse-guard.mjs');
    const blocked = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit -am "Add b"' }, cwd: t.dir }), env: agent, encoding: 'utf8' });
    assert.equal(blocked.status, 2);
    writeFileSync(join(t.dir, 'src/b.txt'), 'b');
    const resFile = join(t.dir, '..', `${task.id}-result.json`);
    writeFileSync(resFile, JSON.stringify({ summary: 'created b', criteria: [{ criterion: 'src/b.txt exists', met: true, evidence: 'cat src/b.txt' }], filesChanged: ['src/b.txt'] }));
    const sub = json(cli(['task', 'submit', task.id, '--result', resFile, '--json'], { cwd: t.dir, env: agent }));
    assert.equal(sub.status, 'COMPLETED');
    const shown = json(cli(['task', 'show', task.id, '--json'], { cwd: t.dir, env: human }));
    assert.deepEqual(shown.result.verification.observedChanges, ['src/b.txt']);
    assert.equal(shown.result.provider.provider, 'claude-code-session');
  } finally { t.cleanup(); }
});

test('15. a missing provider is reported honestly', () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    cli(['init'], { cwd: t.dir, env });
    const list = json(cli(['provider', 'list', '--json'], { cwd: t.dir, env }));
    for (const p of list.ai.filter((x) => x.id !== 'ollama')) assert.equal(p.configured, false);
    const check = json(cli(['provider', 'check', '--json'], { cwd: t.dir, env }));
    assert.equal(check.providers.find((p) => p.id === 'ollama').status, 'UNAVAILABLE');
    assert.equal(check.selection, null);
    const ask = cli(['ai', 'ask', 'hello'], { cwd: t.dir, env });
    assert.equal(ask.code, 7); assert.match(ask.err, /No configured and available AI provider/);
    const plan = json(cli(['plan', 'x', '--json'], { cwd: t.dir, env }));
    const r = json(cli(['run', plan.tasks[0].id, '--json'], { cwd: t.dir, env }));
    assert.equal(r.status, 'BLOCKED'); assert.match(r.reason, /No configured/);
  } finally { t.cleanup(); }
});

test('the author recorded for a command names the agent session that ran it (Claude Code, Codex, other), a label only', async () => {
  const t = tempDir();
  try {
    const env = bareEnv(t.dir);
    json(cli(['init', '--json'], { cwd: t.dir, env }));
    // One target each: a request identical to a pending one returns that one.
    const by = (task, extra) => json(cli(['approval', 'request', 'agent.execute', `task:${task}`, '--json'], { cwd: t.dir, env: { ...env, ...extra } })).requestedBy;
    assert.equal(by('task-a', {}), 'cli');
    assert.equal(by('task-b', { CLAUDECODE: '1' }), 'claude-code-session');
    assert.equal(by('task-c', { CODEX_THREAD_ID: 'thread-test' }), 'codex-session');
    assert.equal(by('task-d', { KELVYRON_MISSION_ID: 'm-test' }), 'agent-session');
  } finally { t.cleanup(); }
});
