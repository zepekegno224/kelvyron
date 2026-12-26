// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The time limit of an agent counts the time it could work, and a lost network is named as such.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { join } from 'node:path';
import { tempDir } from '../helpers.mjs';
import { awakeLimit, classifyFromText } from '../../runtime/adapters/agent-providers/base.mjs';
import { startEgressProxy } from '../../runtime/security/egress-proxy.mjs';

const MIN = 60000;
// A clock moved by hand; `run` lets the limit tick as its timer would.
function limitOn(options) {
  let at = 0;
  const limit = awakeLimit({ ...options, clock: () => at });
  const run = (ms, { writes = false } = {}) => {
    let done = false;
    for (let t = 0; t < ms && !done; t += limit.tickMs) { at += limit.tickMs; if (writes) limit.output(); done = limit.expired(); }
    return done;
  };
  return { limit, run, sleep: (ms) => { at += ms; } };
}

test('a sleep of the computer is not counted in the time limit', () => {
  const { limit, run, sleep } = limitOn({ timeoutMs: 10 * MIN, extension: 3 });
  assert.equal(run(MIN), false);
  sleep(180 * MIN);
  assert.equal(limit.expired(), false, 'three hours asleep after one minute of work');
  assert.equal(Math.round(limit.sleptMs / MIN), 180);
  assert.equal(run(8 * MIN), false);
  assert.equal(run(2 * MIN), true, 'ten minutes awake and silent: the limit');
});

test('an agent that still writes at its limit goes on, up to the extension; a silent one is stopped', () => {
  const busy = limitOn({ timeoutMs: 10 * MIN, extension: 3 });
  assert.equal(busy.run(25 * MIN, { writes: true }), false);
  assert.equal(busy.run(6 * MIN, { writes: true }), true, 'three times the limit, even while writing');
  const stuck = limitOn({ timeoutMs: 10 * MIN, extension: 3 });
  assert.equal(stuck.run(9 * MIN, { writes: true }), false);
  assert.equal(stuck.run(2 * MIN), false, 'it wrote two minutes ago');
  assert.equal(stuck.run(2 * MIN), true, 'silent for longer than a quarter of the limit (3 minutes at most)');
  const off = limitOn({ timeoutMs: 10 * MIN, extension: 1 });
  assert.equal(off.run(9 * MIN, { writes: true }), false);
  assert.equal(off.run(2 * MIN, { writes: true }), true, 'extension 1: the limit, as before');
});

test('a lost network is its own error class, read from the error and not from what the agent wrote', () => {
  const of = (error, extra = {}) => classifyFromText({ exitCode: 1, error, ...extra });
  assert.equal(of("API Error: Couldn't connect through your proxy (ERR_PROXY_TUNNEL): the proxy refused the tunnel: check its credentials"), 'NETWORK');
  assert.equal(of('API Error: Connection dropped (ECONNRESET). Check the proxy set in https_proxy, then try again.'), 'NETWORK');
  assert.equal(of('stream disconnected before completion'), 'NETWORK');
  assert.equal(of(null, { stderr: 'Error: getaddrinfo EAI_AGAIN api.anthropic.com' }), 'NETWORK');
  assert.equal(of('turn failed', { text: 'my test server answered: connection refused' }), 'AGENT_ERROR');
  assert.equal(of('429 Too Many Requests'), 'RATE_LIMIT');
  assert.equal(of('API Error: 503 service unavailable'), 'PROVIDER_ERROR');
});

test('the egress proxy answers 502, not "forbidden", for an allowed host it cannot reach', async () => {
  const t = tempDir('bs-egress-');
  const socket = join(t.dir, 'e.sock');
  const proxy = await startEgressProxy({ socket, allow: ['allowed.example'], resolve: async () => { throw Object.assign(new Error('no network'), { code: 'EAI_AGAIN' }); } });
  const ask = (host) => new Promise((ok, ko) => {
    let out = '';
    const c = connect(socket, () => c.write(`CONNECT ${host}:443 HTTP/1.1\r\n\r\n`));
    c.on('data', (d) => { out += d; }); c.on('end', () => ok(out.split('\r\n')[0])); c.on('error', ko);
  });
  try {
    assert.equal(await ask('allowed.example'), 'HTTP/1.1 502 Bad Gateway');
    assert.equal(await ask('other.example'), 'HTTP/1.1 403 Forbidden', 'a refusal stays a refusal');
    assert.deepEqual([proxy.stats.unreachable, proxy.stats.denied], [1, 1]);
  } finally { await proxy.close(); t.cleanup(); }
});
