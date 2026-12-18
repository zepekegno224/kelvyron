// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Environment variables are named KELVYRON_*; BOOTSTRAP_*, their former names, are still read. The
// rename must never weaken a protection: a setting takes the current name first, a restriction
// marker applies under either name, and what the runtime sets for a child is set under both names so
// a value inherited under the other name never wins. (The rest of the suite sets the former names,
// which covers reading them.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envValue, envFlag, envAny, envPairs, setEnv } from '../../runtime/core/util/env.mjs';
import { globalHome } from '../../runtime/core/paths.mjs';
import { agentEnv, parseResultBlock, RESULT_BEGIN, RESULT_END } from '../../runtime/adapters/agent-providers/base.mjs';
import { NEVER_PASS, passthroughEnv, buildIsolatedEnv } from '../../runtime/security/provider-home.mjs';
import { agentContext } from '../../runtime/cli/commands/util.mjs';
import { main } from '../../runtime/cli/index.mjs';

test('a setting: the current name wins when set and not empty, else the former name', () => {
  assert.equal(envValue({ KELVYRON_HOME: '/a', BOOTSTRAP_HOME: '/b' }, 'HOME'), '/a');
  assert.equal(envValue({ BOOTSTRAP_HOME: '/b' }, 'HOME'), '/b');
  assert.equal(envValue({ KELVYRON_HOME: '', BOOTSTRAP_HOME: '/b' }, 'HOME'), '/b', 'empty means not set');
  assert.equal(envValue({}, 'HOME'), undefined);
  assert.equal(globalHome({ KELVYRON_HOME: '/tmp/kh', BOOTSTRAP_HOME: '/tmp/bh' }), '/tmp/kh');
  assert.equal(globalHome({ BOOTSTRAP_HOME: '/tmp/bh' }), '/tmp/bh');
});

test('a restriction marker applies under either name; the current name set to another value does not lift it', () => {
  assert.ok(envFlag({ KELVYRON_SANDBOX: '1' }, 'SANDBOX'));
  assert.ok(envFlag({ BOOTSTRAP_SANDBOX: '1' }, 'SANDBOX'));
  assert.ok(envFlag({ KELVYRON_SANDBOX: '0', BOOTSTRAP_SANDBOX: '1' }, 'SANDBOX'));
  assert.ok(!envFlag({}, 'SANDBOX'));
  assert.ok(envAny({ KELVYRON_BROKER_SOCKET: '/s' }, 'BROKER_SOCKET'));
  assert.ok(envAny({ KELVYRON_BROKER_SOCKET: '', BOOTSTRAP_BROKER_SOCKET: '/s' }, 'BROKER_SOCKET'));
  for (const k of ['KELVYRON_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'KELVYRON_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'BOOTSTRAP_MISSION_ID']) {
    assert.equal(agentContext({ [k]: '1' }), k, `${k} marks an agent session`);
  }
});

test('inside an agent sandbox, the CLI is restricted under either name', async () => {
  for (const env of [{ KELVYRON_SANDBOX: '1' }, { BOOTSTRAP_SANDBOX: '1' }, { KELVYRON_SANDBOX: '0', BOOTSTRAP_SANDBOX: '1' }]) {
    const err = [];
    const code = await main(['status'], { out: () => {}, err: (s) => err.push(s) }, { PATH: process.env.PATH, ...env });
    assert.notEqual(code, 0, JSON.stringify(env));
    assert.match(err.join('\n'), /not available inside an agent sandbox/, JSON.stringify(env));
  }
});

test('the runtime sets mission markers under both names, over any inherited value', () => {
  const inherited = { KELVYRON_MISSION_ID: 'msn-stale', KELVYRON_PROJECT_ROOT: '/elsewhere', PATH: '/usr/bin' };
  const env = agentEnv(inherited, { missionId: 'msn-new', projectRoot: '/work' });
  for (const k of ['KELVYRON_MISSION_ID', 'BOOTSTRAP_MISSION_ID']) assert.equal(env[k], 'msn-new', k);
  for (const k of ['KELVYRON_PROJECT_ROOT', 'BOOTSTRAP_PROJECT_ROOT']) assert.equal(env[k], '/work', k);
  for (const k of ['KELVYRON_AGENT_SESSION', 'BOOTSTRAP_AGENT_SESSION']) assert.equal(env[k], '1', k);
  assert.deepEqual(envPairs({ SANDBOX: '1' }), { KELVYRON_SANDBOX: '1', BOOTSTRAP_SANDBOX: '1' });
  assert.deepEqual(setEnv({}, 'HOME', '/h'), { KELVYRON_HOME: '/h', BOOTSTRAP_HOME: '/h' });
});

test('the protected home never reaches a sandboxed agent under either name, even when passthrough asks for it', () => {
  assert.ok(NEVER_PASS.test('KELVYRON_HOME')); assert.ok(NEVER_PASS.test('BOOTSTRAP_HOME'));
  const host = { KELVYRON_HOME: '/real', BOOTSTRAP_HOME: '/real', KELVYRON_API_TOKEN: 't', KELVYRON_LOG_LEVEL: 'debug', PATH: '/usr/bin' };
  const passed = passthroughEnv(host, ['KELVYRON_*', 'KELVYRON_HOME', 'BOOTSTRAP_HOME']);
  assert.equal(passed.KELVYRON_HOME, undefined); assert.equal(passed.BOOTSTRAP_HOME, undefined);
  assert.equal(passed.KELVYRON_API_TOKEN, undefined, 'a wildcard never passes a secret-like name');
  assert.equal(passed.KELVYRON_LOG_LEVEL, 'debug');
  // Markers set by the runtime come last and win over anything passed through.
  const { env } = buildIsolatedEnv({ hostEnv: { ...host, KELVYRON_SANDBOX: '0' }, profile: {}, missionHome: '/tmp/mh', config: { security: { agentEnvPassthrough: ['KELVYRON_*'] } }, markers: envPairs({ SANDBOX: '1', MISSION_ID: 'msn-1' }) });
  assert.equal(env.KELVYRON_SANDBOX, '1'); assert.equal(env.BOOTSTRAP_SANDBOX, '1');
  assert.equal(env.KELVYRON_HOME, undefined); assert.equal(env.BOOTSTRAP_HOME, undefined);
});

test('an agent result block is read under the current and the former markers; the prompt asks for the current one', () => {
  assert.equal(RESULT_BEGIN, 'KELVYRON_RESULT_BEGIN'); assert.equal(RESULT_END, 'KELVYRON_RESULT_END');
  assert.deepEqual(parseResultBlock('done\nKELVYRON_RESULT_BEGIN\n{"summary":"a"}\nKELVYRON_RESULT_END'), { summary: 'a' });
  assert.deepEqual(parseResultBlock('done\nBOOTSTRAP_RESULT_BEGIN\n{"summary":"b"}\nBOOTSTRAP_RESULT_END'), { summary: 'b' });
  assert.equal(parseResultBlock('no block here'), null);
});

// Seen live (2026-12-18): every code block of a delivered note lost its fences, so the acceptance
// critic sent the note back twice for code blocks the agent had written.
test('a code block inside the result keeps its fences; a fence around the whole block is removed', () => {
  const note = 'Example:\n\n```bash\nnode --watch index.js\n```\n\nConfig:\n\n```json\n{"a": 1}\n```';
  const block = (inner) => `done\nKELVYRON_RESULT_BEGIN\n${inner}\nKELVYRON_RESULT_END`;
  assert.equal(parseResultBlock(block(JSON.stringify({ summary: 's', content: note }))).content, note);
  assert.equal(parseResultBlock(block('```json\n' + JSON.stringify({ summary: 's', content: note }) + '\n```')).content, note);
  assert.deepEqual(parseResultBlock(block('```\n{"summary":"c"}\n```')), { summary: 'c' });
});

// Seen live (2026-12-17): Claude Code left a raw line break inside a JSON string of its result block
// and the clarify step failed with "no result block".
test('a result block with raw control characters inside its strings is read; other broken JSON is not', () => {
  const B = 'KELVYRON_RESULT_BEGIN\n'; const E = '\nKELVYRON_RESULT_END';
  assert.deepEqual(parseResultBlock(`${B}{"content": "## Contraintes\n| a |\tb |\\n", "summary": "said \\"ok\\""}${E}`), { content: '## Contraintes\n| a |\tb |\n', summary: 'said "ok"' });
  assert.deepEqual(parseResultBlock(`${B}{\n  "a": [1, 2]\n}${E}`), { a: [1, 2] }, 'line breaks between tokens were always fine');
  assert.equal(parseResultBlock(`${B}{"a": 1,}${E}`), null, 'nothing else is repaired');
  assert.equal(parseResultBlock(`${B}{"a": "unterminated}${E}`), null);
});
