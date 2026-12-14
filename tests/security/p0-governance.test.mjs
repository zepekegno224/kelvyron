// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { tempDir, HUMAN } from '../helpers.mjs';
import { AuditLog } from '../../runtime/security/audit-log.mjs';
import { AuthorizationStore, loadSigningKey } from '../../runtime/security/authorization-store.mjs';
import { ApprovalEngine } from '../../runtime/security/approval-engine.mjs';
import { ExecutionGuard } from '../../runtime/security/execution-guard.mjs';
import { classify, classifyCommand } from '../../runtime/security/classification.mjs';
import { redact, redactString } from '../../runtime/security/secret-redaction.mjs';
import { resolveDirectives, sanitizeAiRecommendation, AUTHORITY } from '../../runtime/security/authority.mjs';

function setup(clock) {
  const t = tempDir();
  const audit = new AuditLog(join(t.dir, 'audit.jsonl'));
  const store = new AuthorizationStore(join(t.dir, 'approvals.json'), loadSigningKey(join(t.dir, 'home')));
  const approvals = new ApprovalEngine({ store, audit, clock });
  const guard = new ExecutionGuard({ approvals, audit });
  return { ...t, audit, store, approvals, guard };
}

test('unknown operations default to SENSITIVE', () => {
  assert.equal(classify('something.unheard.of'), 'SENSITIVE');
  assert.equal(classify(undefined), 'SENSITIVE');
  assert.equal(classify('fs.read'), 'READ_ONLY');
  assert.equal(classify('fs.delete'), 'DESTRUCTIVE');
  assert.equal(classify('git.push'), 'EXTERNAL');
});

test('shell commands are classified', () => {
  assert.equal(classifyCommand('git push origin main').action, 'git.push');
  assert.equal(classifyCommand('rm -rf build').action, 'fs.delete');
  assert.equal(classifyCommand('php bin/console doctrine:migrations:migrate').action, 'db.migrate');
  assert.equal(classifyCommand('docker compose down').action, 'container.stop');
  assert.equal(classifyCommand('git status').class, 'READ_ONLY');
  assert.equal(classifyCommand('bootstrap approval grant apr-1').action, 'decision.approve');
  // The same CLI under its alias, by name or by path.
  assert.equal(classifyCommand('kelvyron approval grant apr-1').action, 'decision.approve');
  assert.equal(classifyCommand('~/.local/bin/kelvyron approval approve apr-1').action, 'decision.approve');
  assert.equal(classifyCommand('echo ok && kelvyron approval grant apr-1').action, 'decision.approve');
  assert.equal(classifyCommand('kelvyron status').class, 'READ_ONLY');
});

test('unauthorized sensitive operations are rejected', () => {
  const s = setup();
  try {
    assert.throws(() => s.guard.authorize({ action: 'git.push', target: 'origin/main' }), (e) => e.code === 'UNAUTHORIZED');
    assert.throws(() => s.guard.authorize({ action: 'mystery.op', target: 'x' }), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(s.guard.authorize({ action: 'fs.read', target: 'README.md' }).allowed, true);
    assert.equal(s.audit.read({ type: 'guard.denied' }).length, 2);
  } finally { s.cleanup(); }
});

test('approval is specific to action, target and environment, and single use by default', () => {
  const s = setup();
  try {
    const req = s.approvals.request({ action: 'git.push', target: 'origin/feature-x', environment: 'local', requestedBy: 'agent:tech-lead' });
    s.approvals.grant(req.id, { approver: HUMAN });
    assert.throws(() => s.guard.authorize({ action: 'git.push', target: 'origin/main' }), /denied/);
    assert.throws(() => s.guard.authorize({ action: 'git.merge', target: 'origin/feature-x' }), /denied/);
    assert.throws(() => s.guard.authorize({ action: 'git.push', target: 'origin/feature-x', environment: 'production' }), /denied/);
    assert.equal(s.guard.authorize({ action: 'git.push', target: 'origin/feature-x' }).allowed, true);
    assert.throws(() => s.guard.authorize({ action: 'git.push', target: 'origin/feature-x' }), /denied/, 'second use must fail');
  } finally { s.cleanup(); }
});

test('expired approvals are not reused', () => {
  let t = Date.now();
  const s = setup(() => t);
  try {
    const req = s.approvals.request({ action: 'deploy', target: 'web-app', environment: 'staging' });
    s.approvals.grant(req.id, { approver: HUMAN, expiresInMinutes: 5, maxUses: 3 });
    t += 6 * 60000;
    assert.throws(() => s.guard.authorize({ action: 'deploy', target: 'web-app', environment: 'staging' }), /denied/);
    assert.equal(s.approvals.list({ status: 'EXPIRED' }).length, 1);
  } finally { s.cleanup(); }
});

test('vague approvals and AI or untrusted approvers are refused', () => {
  const s = setup();
  try {
    assert.throws(() => s.approvals.request({ action: 'fs.delete', target: 'go ahead' }), /too vague/);
    assert.throws(() => s.approvals.request({ action: 'fs.delete', target: '*' }), /too vague/);
    const req = s.approvals.request({ action: 'fs.delete', target: 'tmp/out.txt' });
    assert.throws(() => s.approvals.grant(req.id, { approver: { name: 'claude', channel: 'cli-tty', kind: 'ai' } }), /Only a human/);
    assert.throws(() => s.approvals.grant(req.id, { approver: { name: 'someone', channel: 'agent-bash' } }), /not a trusted/);
    s.approvals.reject(req.id, { approver: HUMAN, reason: 'no' });
    assert.throws(() => s.approvals.grant(req.id, { approver: HUMAN }), /REJECTED/);
  } finally { s.cleanup(); }
});

test('revoked approvals cannot be used', () => {
  const s = setup();
  try {
    const req = s.approvals.request({ action: 'git.commit', target: 'repo:feature-x' });
    s.approvals.grant(req.id, { approver: HUMAN });
    s.approvals.revoke(req.id, { approver: HUMAN });
    assert.throws(() => s.guard.authorize({ action: 'git.commit', target: 'repo:feature-x' }), /denied/);
  } finally { s.cleanup(); }
});

test('tampered approval records are detected and not honored', () => {
  const s = setup();
  try {
    const req = s.approvals.request({ action: 'git.push', target: 'origin/x' });
    const file = s.store.file;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(data.records[0], { status: 'APPROVED', approver: { name: 'forged', channel: 'cli-tty' }, expiresAt: '2999-01-01T00:00:00Z', uses: 0, maxUses: 9 });
    writeFileSync(file, JSON.stringify(data));
    assert.equal(s.store.get(req.id).integrity, 'TAMPERED');
    assert.throws(() => s.guard.authorize({ action: 'git.push', target: 'origin/x' }), /denied/);
    assert.throws(() => s.approvals.request({ action: 'git.push', target: 'origin/y' }), (e) => e.code === 'INTEGRITY');
  } finally { s.cleanup(); }
});

test('destructive actions cannot be pre-authorized; others can only via explicit list', () => {
  const s = setup();
  try {
    const g = new ExecutionGuard({ approvals: s.approvals, audit: s.audit, preAuthorized: ['fs.delete', 'ai.invoke.remote'] });
    assert.equal(g.check({ action: 'ai.invoke.remote', target: 'anthropic' }).allowed, true);
    assert.equal(g.check({ action: 'fs.delete', target: 'a.txt' }).allowed, false);
  } finally { s.cleanup(); }
});

test('audit log is hash chained and detects tampering', () => {
  const s = setup();
  try {
    s.audit.record('x.one', { a: 1 });
    s.audit.record('x.two', { apiKey: 'sk-ant-abcdefghijklmnop1234' });
    { const v = s.audit.verify(); assert.equal(v.valid, true); assert.equal(v.entries, 2); }
    const raw = readFileSync(s.audit.file, 'utf8');
    assert.ok(!raw.includes('sk-ant-abcdefghijklmnop1234'), 'secret must not be logged');
    writeFileSync(s.audit.file, raw.replace('"a":1', '"a":2'));
    assert.equal(s.audit.verify().valid, false);
  } finally { s.cleanup(); }
});

test('keyed audit log rejects a fully recomputed chain and truncation', async () => {
  const { AuditLog } = await import('../../runtime/security/audit-log.mjs');
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { randomBytes } = await import('node:crypto');
  const dir = mkdtempSync(join(tmpdir(), 'auditkey-'));
  const key = randomBytes(32);
  const a = new AuditLog(join(dir, 'audit.jsonl'), key);
  a.record('x.one', { a: 1 }); a.record('x.two', { b: 2 }); a.record('x.three', { c: 3 });
  assert.equal(a.verify().valid, true);
  const raw = readFileSync(a.file, 'utf8');
  // Attacker without the key rewrites the log with a consistent, recomputed hash chain.
  writeFileSync(a.file, '');
  const forger = new AuditLog(join(dir, 'audit.jsonl'), randomBytes(32));
  forger.headFile = join(dir, 'ignored-head.json');
  forger.record('x.one', { a: 999 });
  assert.equal(a.verify().valid, false, 'forged entries must fail MAC verification');
  // Truncation: drop the last line of the genuine log.
  writeFileSync(a.file, raw.split('\n').filter(Boolean).slice(0, 2).join('\n') + '\n');
  assert.equal(a.verify().valid, false, 'truncation must be detected via the head record');
});

test('secret redaction', () => {
  const text = 'key=sk-ant-api03-ABCDEFGHIJKLMNOPQRST and ghp_abcdefghijklmnopqrstuvwxyz123456 url postgres://u:hunter22@db/x AKIAABCDEFGHIJKLMNOP Bearer abcdefghijklmnopqrstu';
  const out = redactString(text, { env: {} });
  for (const s of ['sk-ant-api03', 'ghp_abc', 'hunter22', 'AKIAABCD', 'abcdefghijklmnopqrstu']) assert.ok(!out.includes(s), `${s} leaked: ${out}`);
  assert.equal(redactString('MY_TOKEN value: s3cr3tvalue99', { env: { MY_TOKEN: 's3cr3tvalue99' } }).includes('s3cr3tvalue99'), false);
  assert.deepEqual(redact({ password: 'x1234', nested: { name: 'ok' } }, { env: {} }), { password: '[REDACTED:FIELD]', nested: { name: 'ok' } });
  const pk = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----';
  assert.equal(redactString(pk, { env: {} }), '[REDACTED:PRIVATE_KEY]');
});

test('authority hierarchy: AI recommendations never override humans or policy', () => {
  const r = resolveDirectives([
    { subject: 'priority', value: 'low', level: AUTHORITY.AI_RECOMMENDATION },
    { subject: 'priority', value: 'high', level: AUTHORITY.HUMAN_OWNER },
    { subject: 'deploy', value: 'blocked', level: AUTHORITY.PROJECT_POLICY },
    { subject: 'deploy', value: 'allowed', level: AUTHORITY.AI_RECOMMENDATION },
  ]);
  assert.deepEqual(r.priority, { value: 'high', source: 'HUMAN_OWNER' });
  assert.equal(r.deploy.value, 'blocked');
  const s = sanitizeAiRecommendation({ plan: 'x', approved: true, status: 'COMPLETED' });
  assert.deepEqual(s.stripped.sort(), ['approved', 'status']);
});
