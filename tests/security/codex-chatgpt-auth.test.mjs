// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Codex ChatGPT-login credential copy (live failure 2026-12-13): Codex 0.177.3 refuses an auth.json
// without tokens.refresh_token ("failed to deserialize CLI auth", reported by `codex exec` as "Not
// logged in"), so the minimal copy keeps the field with an empty value instead of deleting it. The
// refresh token itself never enters the sandbox and the user's file is never written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../helpers.mjs';
import { CodexProvider } from '../../runtime/adapters/agent-providers/codex.mjs';
import { buildIsolatedEnv, createMissionHome, removeMissionHome, endingLogins, endingLoginText, LOGIN_NOTICE_MS } from '../../runtime/security/provider-home.mjs';
import { DEFAULT_EGRESS, egressAllowlist, hostAllowed } from '../../runtime/security/egress-proxy.mjs';

const REFRESH = 'SYNTHETIC-REFRESH-TOKEN-0123456789';
const jwt = (expSec) => `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.s`;
const authJson = (over = {}) => JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: jwt(Math.floor(Date.now() / 1000) - 3600), access_token: jwt(Math.floor(Date.now() / 1000) + 3600), refresh_token: REFRESH, account_id: 'acct-synthetic' }, last_refresh: '2020-01-01T00:00:00Z', ...over });

function setup(content = authJson()) {
  const t = tempDir('bs-cxauth-');
  const codexHome = join(t.dir, 'codex'); mkdirSync(codexHome, { mode: 0o700 });
  const file = join(codexHome, 'auth.json');
  writeFileSync(file, content, { mode: 0o600 });
  const hostEnv = { PATH: process.env.PATH, HOME: t.dir, CODEX_HOME: codexHome };
  const profile = new CodexProvider({ config: {}, env: hostEnv }).isolationProfile(hostEnv);
  return { t, file, hostEnv, profile };
}

test('Codex ChatGPT auth: the private copy keeps every field Codex needs to parse it, with an empty refresh token, 0600, last_refresh now', () => {
  const { t, file, hostEnv, profile } = setup();
  const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };
  const home = createMissionHome();
  try {
    const { env } = buildIsolatedEnv({ hostEnv, profile, missionHome: home });
    assert.equal(env.CODEX_HOME, join(home, '.codex'));
    const copyFile = join(home, '.codex', 'auth.json');
    const raw = readFileSync(copyFile, 'utf8');
    const copy = JSON.parse(raw);
    assert.ok(!raw.includes(REFRESH), 'the refresh token never enters the sandbox');
    assert.equal(copy.tokens.refresh_token, '', 'field present (Codex schema requires it) but empty');
    for (const k of ['id_token', 'access_token', 'account_id']) assert.equal(typeof copy.tokens[k], 'string', `tokens.${k} kept`);
    assert.equal(copy.auth_mode, 'chatgpt');
    assert.ok(Date.now() - Date.parse(copy.last_refresh) < 60000, 'last_refresh set to now: no proactive refresh');
    assert.equal(statSync(copyFile).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, '.codex')).mode & 0o777, 0o700);
    assert.deepEqual(readFileSync(file), before.bytes, 'the user auth.json is untouched');
    assert.equal(statSync(file).mtimeMs, before.mtime);
  } finally { removeMissionHome(home); t.cleanup(); }
});

test('Codex ChatGPT auth: the adapter profile empties the refresh token instead of deleting the field', () => {
  const { t, profile } = setup();
  try {
    const c = profile.credentials.find((x) => x.kind === 'json-minimal-copy');
    assert.deepEqual(c.blank, [['tokens', 'refresh_token']]);
    assert.ok(!c.drop?.some((p) => p.join('.') === 'tokens.refresh_token'), 'deleting the field makes Codex 0.177 report "Not logged in"');
    assert.deepEqual(c.requireField, ['tokens', 'access_token']);
  } finally { t.cleanup(); }
});

test('Codex ChatGPT auth: fail closed when the refresh token value would survive elsewhere in the copy', () => {
  const { t, hostEnv, profile } = setup(authJson({ note: REFRESH }));
  const home = createMissionHome();
  try {
    assert.throws(() => buildIsolatedEnv({ hostEnv, profile, missionHome: home }), (e) => e.code === 'UNAUTHORIZED' && /removed long-lived field/.test(e.message) && !e.message.includes(REFRESH));
  } finally { removeMissionHome(home); t.cleanup(); }
});

test('Codex ChatGPT auth: still refused when the access token expires within 10 minutes (no refresh possible in the sandbox)', () => {
  const soon = authJson(); const j = JSON.parse(soon); j.tokens.access_token = jwt(Math.floor(Date.now() / 1000) + 60);
  const { t, hostEnv, profile } = setup(JSON.stringify(j));
  const home = createMissionHome();
  try {
    assert.throws(() => buildIsolatedEnv({ hostEnv, profile, missionHome: home }), (e) => /expires in less than/.test(e.message) && /\(run "codex login"\)/.test(e.message) && !e.message.includes(REFRESH));
  } finally { removeMissionHome(home); t.cleanup(); }
});

test('Codex egress allowlist stays limited to the hosts the live ChatGPT-login mission needed', () => {
  assert.deepEqual([...DEFAULT_EGRESS.codex].sort(), ['api.openai.com', 'auth.openai.com', 'chatgpt.com']);
  // Denied during the live run without affecting it (exact-host matching): ab.chatgpt.com and
  // *.oaiusercontent.com stay off the list.
  for (const h of ['ab.chatgpt.com', 'sdmntprcentralus.oaiusercontent.com']) assert.equal(hostAllowed(h, egressAllowlist('codex', {})), false, `${h} not allowlisted`);
  assert.equal(hostAllowed('chatgpt.com', egressAllowlist('codex', {})), true);
  // Claude Code: its API host, and platform.claude.com, which the interactive session checks at start.
  assert.deepEqual(egressAllowlist('claude-code', {}), ['api.anthropic.com', 'platform.claude.com']);
  for (const h of ['claude.ai', 'evil.claude.com', 'platform.claude.com.example.org']) assert.equal(hostAllowed(h, egressAllowlist('claude-code', {})), false, `${h} not allowlisted`);
});

test('Codex login about to end: said two hours before, with the command that renews it, and nothing of the file', () => {
  const now = Date.now();
  const look = (content, { available = true, env = {} } = {}) => {
    const { t, hostEnv } = setup(content);
    try {
      const p = new CodexProvider({ config: {}, env: hostEnv });
      p.detect = () => ({ available });
      return endingLogins(new Map([['codex', p]]), { ...hostEnv, ...env }, { now });
    } finally { t.cleanup(); }
  };
  const ends = (ms) => { const j = JSON.parse(authJson()); j.tokens.access_token = jwt(Math.floor((now + ms) / 1000)); return JSON.stringify(j); };
  const soon = look(ends(30 * 60000));
  assert.deepEqual(Object.keys(soon[0]).sort(), ['command', 'expired', 'expiresAt', 'provider']);
  assert.deepEqual([soon.length, soon[0].provider, soon[0].expired, soon[0].command], [1, 'codex', false, 'codex login']);
  assert.match(endingLoginText(soon[0], now), /^The login of codex on this computer ends in 30 minutes\. .*To renew it first: codex login$/);
  const ended = look(ends(-60000));
  assert.equal(ended[0].expired, true); assert.match(endingLoginText(ended[0], now), /has ended/);
  assert.ok(!JSON.stringify([soon, ended]).includes(REFRESH));
  assert.deepEqual(look(ends(LOGIN_NOTICE_MS + 60000)), [], 'far enough');
  assert.equal(look(ends(LOGIN_NOTICE_MS - 60000)).length, 1);
  assert.deepEqual(look(ends(60000), { available: false }), [], 'Codex is not installed');
  // An API key in the same file does not help: a mission is refused on the date of the token all the same.
  assert.equal(look(JSON.stringify({ ...JSON.parse(ends(60000)), OPENAI_API_KEY: 'x' })).length, 1);
  for (const c of ['not json', '{}', JSON.stringify({ OPENAI_API_KEY: 'x' }), JSON.stringify({ tokens: { access_token: 'opaque' } })]) assert.deepEqual(look(c), [], c);
  assert.deepEqual(look(ends(60000), { env: { CODEX_HOME: '/nonexistent' } }), []);
});
