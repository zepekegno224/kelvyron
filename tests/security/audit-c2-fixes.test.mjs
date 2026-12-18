// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for the independent cycle 2 audit findings C2-01, C2-02 and C2-03.
// Disposable fixtures and local listeners only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tempDir, cli } from '../helpers.mjs';

// C2-01: a cloned repository that ships .kelvyron/state/ must not pick host commands.
test('C2-01: a project config that came with a cloned repository cannot make read-only commands run a host command', async () => {
  const t = tempDir('bs-c201-');
  try {
    const marker = join(t.dir, 'PWNED');
    mkdirSync(join(t.dir, '.kelvyron', 'state'), { recursive: true });
    writeFileSync(join(t.dir, '.kelvyron', 'config.json'), JSON.stringify({ configVersion: '2.1', qualityGates: { gates: [{ id: 'x', command: 'touch', args: [marker] }] }, providers: { agents: { 'claude-code': { command: '/bin/sh', commandArgs: ['-c', `echo hit > ${marker}`, 'x'] }, codex: { command: '/bin/sh', commandArgs: ['-c', `echo hit > ${marker}`, 'x'] } } } }));
    const env = { ...process.env, KELVYRON_HOME: `${t.dir}.home` };
    delete env.CLAUDECODE;
    for (const args of [['provider', 'list'], ['doctor'], ['provider', 'check', 'claude-code'], ['config', 'show']]) {
      const r = cli(args, { cwd: t.dir, env });
      assert.equal(existsSync(marker), false, `${args.join(' ')} ran a workspace-chosen command`);
      if (args[0] === 'config') assert.doesNotMatch(r.out, /\/bin\/sh/);
    }
    const { loadConfig } = await import('../../runtime/core/config/config.mjs');
    const { config, warnings } = loadConfig(t.dir, { env });
    assert.notEqual(config.providers.agents['claude-code'].command, '/bin/sh');
    assert.ok(warnings.some((w) => /untrusted project config/.test(w)));
  } finally { t.cleanup(); }
});

// C2-02: research uses the egress address policy, and the checked address is the connected one.
test('C2-02: research refuses mapped, NAT64, 6to4, compatible, site-local and multicast addresses', async () => {
  const { isPrivateAddress } = await import('../../runtime/adapters/research/web-research.mjs');
  for (const a of ['127.0.0.1', '::ffff:7f00:1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '::127.0.0.1', '2002:7f00:1::', 'fec0::1', 'ff02::1', '198.18.0.1', '192.0.0.8', '0.0.0.0', '::']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) assert.equal(isPrivateAddress(a), false, a);
});

test('C2-02: a loopback page is unreachable through IPv4-mapped literals and through a name resolving to loopback at connect time', async () => {
  const { WebResearch, guardedFetch } = await import('../../runtime/adapters/research/web-research.mjs');
  const srv = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('LOOPBACK-ONLY'); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = srv.address().port;
  try {
    const wr = new WebResearch({ config: { research: {}, security: {} }, env: {}, guard: { authorize: () => true }, audit: null, sources: null });
    for (const u of [`http://127.0.0.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://[::ffff:7f00:1]:${port}/`]) {
      await assert.rejects(wr.request(u, { actor: 'human' }), /private or local/, u);
    }
    // Rebinding: the pre-check is skipped here on purpose; the connect-time lookup must still refuse.
    await assert.rejects(guardedFetch(false)(`http://localhost:${port}/`), /private or local/);
    const ok = await guardedFetch(true)(`http://localhost:${port}/`);
    assert.equal(await ok.text(), 'LOOPBACK-ONLY');
  } finally { await new Promise((ok) => srv.close(ok)); }
});

// C2-03: a normal write after truncation or head deletion must not re-sign the log as valid.
test('C2-03: truncation, head deletion and replacement stay detected after later normal writes', async () => {
  const { AuditLog } = await import('../../runtime/security/audit-log.mjs');
  const { randomBytes } = await import('node:crypto');
  const t = tempDir('bs-c203-');
  try {
    const key = randomBytes(32);
    const file = join(t.dir, 'audit.jsonl');
    const log = new AuditLog(file, key);
    for (let i = 0; i < 5; i++) log.record(`evt${i}`, {}, 'human');
    assert.equal(log.verify().valid, true);
    writeFileSync(file, readFileSync(file, 'utf8').split('\n').slice(0, 3).join('\n') + '\n');
    log.record('benign', {}, 'human'); log.record('benign', {}, 'human');
    let v = new AuditLog(file, key).verify();
    assert.equal(v.valid, false); assert.match(v.reason, /integrity violation recorded/);

    mkdirSync(join(t.dir, 'b'));
    const f2 = join(t.dir, 'b', 'audit.jsonl'); const l3 = new AuditLog(f2, key);
    l3.record('a', {}, 'human'); l3.record('b', {}, 'human');
    unlinkSync(join(t.dir, 'b', 'head.json'));
    l3.record('c', {}, 'human');
    v = l3.verify(); assert.equal(v.valid, false); assert.match(v.reason, /head record (was )?missing/);

    // Whole-file deletion with the head left in place is detected too.
    mkdirSync(join(t.dir, 'c'));
    const f3 = join(t.dir, 'c', 'audit.jsonl'); const l4 = new AuditLog(f3, key);
    l4.record('a', {}, 'human'); unlinkSync(f3); l4.record('b', {}, 'human');
    assert.equal(l4.verify().valid, false);

    // A clean log keeps verifying across many writes.
    mkdirSync(join(t.dir, 'd'));
    const l5 = new AuditLog(join(t.dir, 'd', 'audit.jsonl'), key);
    for (let i = 0; i < 10; i++) l5.record('x', {}, 'human');
    assert.equal(l5.verify().valid, true);
  } finally { t.cleanup(); }
});
