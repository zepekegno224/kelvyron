// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Environment variables are named KELVYRON_<NAME>, and only that name is read: a variable under
// another prefix (OTHER_HOME below) never sets anything and never lifts or adds a restriction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envValue, envFlag, envAny, envPairs, setEnv, envName } from '../../runtime/core/util/env.mjs';
import { globalHome } from '../../runtime/core/paths.mjs';
import { agentEnv, missingResultReason, parseResultBlock, RESULT_BEGIN, RESULT_END } from '../../runtime/adapters/agent-providers/base.mjs';
import { NEVER_PASS, passthroughEnv, buildIsolatedEnv } from '../../runtime/security/provider-home.mjs';
import { agentContext } from '../../runtime/cli/commands/util.mjs';
import { main } from '../../runtime/cli/index.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';

test('a setting is read under KELVYRON_<NAME> only, when set and not empty', () => {
  assert.equal(envName('HOME'), 'KELVYRON_HOME');
  assert.equal(envValue({ KELVYRON_HOME: '/a' }, 'HOME'), '/a');
  assert.equal(envValue({ KELVYRON_HOME: '' }, 'HOME'), undefined, 'empty means not set');
  assert.equal(envValue({ OTHER_HOME: '/b' }, 'HOME'), undefined);
  assert.equal(envValue({}, 'HOME'), undefined);
  assert.equal(globalHome({ KELVYRON_HOME: '/tmp/kh' }), '/tmp/kh');
  assert.equal(globalHome({ OTHER_HOME: '/tmp/bh' }), join(homedir(), '.kelvyron'), 'without KELVYRON_HOME: ~/.kelvyron');
});

test('a restriction marker: KELVYRON_<NAME>; each agent marker marks an agent session', () => {
  assert.ok(envFlag({ KELVYRON_SANDBOX: '1' }, 'SANDBOX'));
  assert.ok(!envFlag({ KELVYRON_SANDBOX: '0' }, 'SANDBOX'));
  assert.ok(!envFlag({}, 'SANDBOX'));
  assert.ok(envAny({ KELVYRON_BROKER_SOCKET: '/s' }, 'BROKER_SOCKET'));
  assert.ok(!envAny({ KELVYRON_BROKER_SOCKET: '' }, 'BROKER_SOCKET'));
  for (const k of ['KELVYRON_SANDBOX', 'KELVYRON_BROKER_SOCKET', 'KELVYRON_MISSION_ID', 'KELVYRON_AGENT_SESSION', 'CLAUDECODE', 'CODEX_SANDBOX']) {
    assert.equal(agentContext({ [k]: '1' }), k, `${k} marks an agent session`);
  }
});

test('inside an agent sandbox, the CLI is restricted', async () => {
  const err = [];
  const code = await main(['status'], { out: () => {}, err: (s) => err.push(s) }, { PATH: process.env.PATH, KELVYRON_SANDBOX: '1' });
  assert.notEqual(code, 0);
  assert.match(err.join('\n'), /not available inside an agent sandbox/);
});

test('the runtime sets the mission markers over any inherited value', () => {
  const inherited = { KELVYRON_MISSION_ID: 'msn-stale', KELVYRON_PROJECT_ROOT: '/elsewhere', PATH: '/usr/bin' };
  const env = agentEnv(inherited, { missionId: 'msn-new', projectRoot: '/work' });
  assert.equal(env.KELVYRON_MISSION_ID, 'msn-new');
  assert.equal(env.KELVYRON_PROJECT_ROOT, '/work');
  assert.equal(env.KELVYRON_AGENT_SESSION, '1');
  assert.deepEqual(envPairs({ SANDBOX: '1' }), { KELVYRON_SANDBOX: '1' });
  assert.deepEqual(setEnv({}, 'HOME', '/h'), { KELVYRON_HOME: '/h' });
});

test('the protected home never reaches a sandboxed agent, even when passthrough asks for it', () => {
  assert.ok(NEVER_PASS.test('KELVYRON_HOME'));
  const host = { KELVYRON_HOME: '/real', KELVYRON_API_TOKEN: 't', KELVYRON_LOG_LEVEL: 'debug', PATH: '/usr/bin' };
  const passed = passthroughEnv(host, ['KELVYRON_*', 'KELVYRON_HOME']);
  assert.equal(passed.KELVYRON_HOME, undefined);
  assert.equal(passed.KELVYRON_API_TOKEN, undefined, 'a wildcard never passes a secret-like name');
  assert.equal(passed.KELVYRON_LOG_LEVEL, 'debug');
  // Markers set by the runtime come last and win over anything passed through.
  const { env } = buildIsolatedEnv({ hostEnv: { ...host, KELVYRON_SANDBOX: '0' }, profile: {}, missionHome: '/tmp/mh', config: { security: { agentEnvPassthrough: ['KELVYRON_*'] } }, markers: envPairs({ SANDBOX: '1', MISSION_ID: 'msn-1' }) });
  assert.equal(env.KELVYRON_SANDBOX, '1');
  assert.equal(env.KELVYRON_HOME, undefined);
});

test('an agent result block is read under its markers only; the prompt asks for them', () => {
  assert.equal(RESULT_BEGIN, 'KELVYRON_RESULT_BEGIN'); assert.equal(RESULT_END, 'KELVYRON_RESULT_END');
  assert.deepEqual(parseResultBlock('done\nKELVYRON_RESULT_BEGIN\n{"summary":"a"}\nKELVYRON_RESULT_END'), { summary: 'a' });
  assert.equal(parseResultBlock('done\nOTHER_RESULT_BEGIN\n{"summary":"b"}\nOTHER_RESULT_END'), null);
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

test('missingResultReason: a block that is not valid JSON is not the same as no block', () => {
  assert.equal(missingResultReason(`done\n${RESULT_BEGIN}\n{"a": [1}\n${RESULT_END}`), 'unreadable result block (not valid JSON)');
  for (const text of ['done', `${RESULT_BEGIN}\n{"a": 1}`, `${RESULT_END}\n${RESULT_BEGIN}`, undefined]) assert.equal(missingResultReason(text), 'no result block', String(text));
});
