// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Acceptance criteria Bootstrap checks itself (runtime/core/validation/quality-gates.mjs): besides
// "<path> exists", "<path> contains "<text>"" is read by Bootstrap (a regular file inside the
// workspace, no link followed, never echoed) and "`<command>` passes" runs like the task test
// command, in the validation sandbox on a disposable copy, never on the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { ValidationEngine } from '../../runtime/core/validation/validation-engine.mjs';
import { gatesForTask, criterionCommand, criterionContains } from '../../runtime/core/validation/quality-gates.mjs';

const FAKE = join(REPO, 'tests', 'fixtures', 'fake-agent-cli.mjs');

test('criteria Bootstrap can check are recognised; anything else stays reported by the agent', () => {
  assert.deepEqual(criterionContains('README.md contains "Hello"'), { path: 'README.md', text: 'Hello' });
  assert.deepEqual(criterionContains("`docs/a.md` contains 'two words'"), { path: 'docs/a.md', text: 'two words' });
  for (const c of ['../x contains "a"', '/etc/passwd contains "root"', 'a/../../b contains "x"', 'README.md mentions "Hello"']) assert.equal(criterionContains(c), null, c);
  assert.equal(criterionCommand('`npm test` passes'), 'npm test');
  assert.equal(criterionCommand('The command `node --test` succeeds.'), 'node --test');
  assert.equal(criterionCommand('running `make check` exits with code 0'), 'make check');
  for (const c of ['npm test passes', 'tests pass', '`a` fails']) assert.equal(criterionCommand(c), null, c);
  const checks = gatesForTask({ type: 'implementation', acceptanceCriteria: ['greet works', 'src/a.txt contains "hi"', '`node --test` passes'] });
  const has = checks.find((c) => c.gateId === 'criteria:contains:2');
  assert.deepEqual([has.method, has.path, has.text, has.mandatory, has.verification], ['contains', 'src/a.txt', 'hi', true, 'INDEPENDENTLY_VERIFIED']);
  const cmd = checks.find((c) => c.gateId === 'criteria:command:3');
  assert.deepEqual([cmd.method, cmd.command, cmd.writable, cmd.mandatory], ['command', 'node --test', 'copy', true]);
  assert.equal(checks.filter((c) => String(c.gateId).startsWith('criteria:')).length, 2, '"greet works" adds no check of its own');
});

test('"contains": read inside the workspace only, never through a link, never echoed', async () => {
  const t = tempDir();
  const outside = tempDir();
  try {
    mkdirSync(join(t.dir, 'src'));
    writeFileSync(join(t.dir, 'src', 'a.txt'), 'hello SECRET-LOOKING-CONTENT world\n');
    writeFileSync(join(outside.dir, 'host.txt'), 'hello from the host\n');
    symlinkSync(join(outside.dir, 'host.txt'), join(t.dir, 'link.txt'));
    symlinkSync(outside.dir, join(t.dir, 'linkdir'));
    writeFileSync(join(t.dir, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
    const v = new ValidationEngine({});
    const one = async (path, text) => (await v.run('t', [{ method: 'contains', path, text, root: t.dir, mandatory: true }], {})).results[0];
    let r = await one('src/a.txt', 'world');
    assert.equal(r.result, 'PASS'); assert.deepEqual(r.evidence, { path: 'src/a.txt', found: true });
    r = await one('src/a.txt', 'absent');
    assert.equal(r.result, 'FAIL'); assert.equal(r.evidence.found, false);
    assert.ok(!JSON.stringify(r).includes('SECRET-LOOKING'), 'the file content is never returned');
    assert.equal((await one('missing.txt', 'x')).result, 'FAIL');
    r = await one('link.txt', 'hello');
    assert.equal(r.result, 'FAIL'); assert.match(r.evidence.reason, /link/);
    r = await one('linkdir/host.txt', 'hello');
    assert.equal(r.result, 'FAIL'); assert.match(r.evidence.reason, /outside/);
    assert.equal((await one('../x', 'a')).result, 'FAIL');
    r = await one('big.txt', 'a');
    assert.equal(r.result, 'UNKNOWN', 'a file too large is not read, and nothing passes');
    assert.equal((await one('src', 'a')).result, 'FAIL', 'a directory is not a file');
  } finally { t.cleanup(); outside.cleanup(); }
});

async function setup() {
  const t = tempDir();
  initRepo(t.dir, { 'README.md': '# app\n' });
  const e = scriptedEnv(t.dir, []);
  const rt = makeRuntime(t.dir, e, { providers: { agents: { order: ['claude-code'], 'claude-code': { command: process.execPath, commandArgs: [FAKE, 'claude'] } } } });
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { ...t, rt };
}
async function runApproved(rt, taskId) {
  let o = await rt.orchestrator.runTask(taskId);
  if (o.status === 'BLOCKED' && o.approval) { grantAll(rt); rt.tasks.unblock(taskId); o = await rt.orchestrator.runTask(taskId); }
  return o;
}
const newTask = (rt, criteria, title = 'Add feature file') => rt.tasks.create({ title, objective: 'Create src/feature.txt', type: 'implementation', assignedAgent: 'senior-engineer', files: ['src/'], acceptanceCriteria: criteria });

test('a mission: criteria Bootstrap checks pass only when true, whatever the agent reports (real validation sandbox)', async () => {
  const s = await setup();
  try {
    // The (mocked) agent writes "implemented: Create src/feature.txt" and reports every criterion met.
    const good = newTask(s.rt, ['src/feature.txt contains "implemented:"', '`test -s src/feature.txt` passes']);
    const o = await runApproved(s.rt, good.id);
    const results = s.rt.tasks.get(good.id).validation.results;
    const has = results.find((r) => r.gateId === 'criteria:contains:1');
    const cmd = results.find((r) => r.gateId === 'criteria:command:2');
    assert.equal(has?.result, 'PASS', JSON.stringify(has));
    assert.equal(cmd?.result, 'PASS', JSON.stringify(cmd)); assert.equal(cmd.evidence.sandboxed, true);
    assert.equal(o.status, 'COMPLETED', JSON.stringify(o));
    // The agent says met, Bootstrap finds otherwise: the task fails.
    const bad = newTask(s.rt, ['src/feature.txt contains "not written by the agent"', '`test -f src/other.txt` passes'], 'Add feature file again');
    const ob = await runApproved(s.rt, bad.id);
    const rb = s.rt.tasks.get(bad.id).validation.results;
    assert.equal(rb.find((r) => r.gateId === 'criteria:contains:1')?.result, 'FAIL');
    assert.equal(rb.find((r) => r.gateId === 'criteria:command:2')?.result, 'FAIL');
    assert.notEqual(ob.status, 'COMPLETED', JSON.stringify(ob));
    assert.ok(!existsSync(join(s.dir, 'src', 'other.txt')));
    assert.match(readFileSync(join(s.dir, 'src', 'feature.txt'), 'utf8'), /implemented:/);
  } finally { s.cleanup(); rmSync(`${s.dir}.log`, { recursive: true, force: true }); }
});
