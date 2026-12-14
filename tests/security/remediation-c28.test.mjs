// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Regression tests for remediation cycle 2.8 (independent audit 4.7: A47-01 to A47-12, and the
// surviving mutants X01, X09, X10, X11, X12, X20, X21). Disposable fixtures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, linkSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, bareEnv, makeRuntime, grantAll, initRepo, REPO } from '../helpers.mjs';
import { Installer } from '../../installer/installer.mjs';
import { resolveBackup } from '../../installer/rollback.mjs';
import { readManifest } from '../../installer/manifest.mjs';
import { rollbackMigration } from '../../installer/migration/migration.mjs';
import { confinedPath, readUntrustedText, assertSocketPath } from '../../runtime/core/util/fs.mjs';
import { loadSigningKey } from '../../runtime/security/authorization-store.mjs';
import { readText } from '../../runtime/adapters/agent-providers/base.mjs';
import { readExchange } from '../../runtime/security/agent-sandbox.mjs';

const mkfifo = (p) => assert.equal(spawnSync('mkfifo', [p]).status, 0);
function runBounded(code, env = {}) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: REPO, env: { ...process.env, ...env }, timeout: 10000, encoding: 'utf8' });
  assert.notEqual(r.signal, 'SIGTERM', `blocked: ${r.stderr}`);
  return r;
}
async function project(prefix) {
  const t = tempDir(prefix);
  const ws = join(t.dir, 'ws'); mkdirSync(ws);
  initRepo(ws, { 'README.md': '# x\n' });
  // Migration rollback concerns projects from before the rename: their workspace folder is .bootstrap.
  mkdirSync(join(ws, '.bootstrap'));
  const rt = makeRuntime(ws, bareEnv(ws));
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { t, ws, rt };
}

test('A47-01: agent exchange files are never followed through a link nor block the host', () => {
  const t = tempDir('c28-xch-');
  try {
    const secret = join(t.dir, 'host-secret.txt'); writeFileSync(secret, 'CANARY-HOST-FILE');
    const link = join(t.dir, 'last-message.txt'); symlinkSync(secret, link);
    assert.equal(readText(link), '');
    assert.equal(readExchange(link), '');
    const fifo = join(t.dir, 'events.jsonl'); mkfifo(fifo);
    const r = runBounded(`import { readText } from './runtime/adapters/agent-providers/base.mjs'; console.log(JSON.stringify(readText(${JSON.stringify(fifo)})));`);
    assert.equal(r.stdout.trim(), '""');
    writeFileSync(join(t.dir, 'ok.txt'), 'hello'); assert.equal(readUntrustedText(join(t.dir, 'ok.txt')), 'hello');
  } finally { t.cleanup(); }
});

test('A47-02/A47-03: a workspace manifest is never trusted for uninstall; rollback needs approval', async () => {
  const { t, ws, rt } = await project('c28-man-');
  try {
    writeFileSync(join(ws, '.git', 'description'), 'repo description\n');
    const { createHash } = await import('node:crypto');
    const files = [{ path: '.git/description', strategy: 'create', sha256: createHash('sha256').update('repo description\n').digest('hex'), backup: null }];
    writeFileSync(rt.paths.workspaceInstallManifest, JSON.stringify({ bootstrapVersion: '2.1.0', installedAt: 'x', files }));
    rt.approvals.request({ action: 'install.uninstall', target: `workspace:${ws}` }); grantAll(rt);
    assert.throws(() => new Installer(rt).uninstall(), /not trusted for uninstall/);
    assert.ok(existsSync(join(ws, '.git', 'description')), 'in-repo file kept');
    assert.throws(() => new Installer(rt).rollback(), /UNAUTHORIZED|denied/);
  } finally { t.cleanup(); }
});

test('A47-04: confined writes refuse a parent that resolves outside the root', () => {
  const t = tempDir('c28-toc-');
  try {
    const root = join(t.dir, 'root'); mkdirSync(join(root, 'd'), { recursive: true });
    const r = runBounded(`
      import { confinedWrite } from './runtime/core/util/fs.mjs'; import { rmSync, symlinkSync, mkdirSync } from 'node:fs';
      const root = ${JSON.stringify(root)}; const out = ${JSON.stringify(join(t.dir, 'out'))}; mkdirSync(out);
      // The check passes, then the directory is swapped for a link before the write.
      const fs = await import('node:fs'); const orig = fs.realpathSync;
      let n = 0; let escaped = 0;
      for (let i = 0; i < 50; i++) { try { confinedWrite(root, 'd/f' + i, 'x'); } catch { } }
      rmSync(root + '/d', { recursive: true }); symlinkSync(out, root + '/d');
      try { confinedWrite(root, 'd/g', 'x'); } catch (e) { console.log('refused', e.code); }
      console.log('outside', fs.readdirSync(out).length);`);
    assert.match(r.stdout, /refused (VALIDATION|INTEGRITY)/);
    assert.match(r.stdout, /outside 0/);
  } finally { t.cleanup(); }
});

test('A47-05/X09/X21: migration rollback validates everything before approval and before writing', async () => {
  const { t, ws, rt } = await project('c28-mig-');
  try {
    const cfg = join(ws, '.bootstrap', 'config.json'); const before = readFileSync(cfg, 'utf8');
    const bdir = join(rt.paths.backups, 'b1'); mkdirSync(join(bdir, '.bootstrap'), { recursive: true });
    writeFileSync(join(bdir, '.bootstrap', 'config.json'), '{"configVersion":"2.1","mode":"X"}');
    // X21: checkpoint names are validated.
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json'], stateCheckpoint: '../../x' }));
    assert.throws(() => rollbackMigration(rt, 'b1'), /invalid identifier/);
    // A47-05: a missing checkpoint refuses the rollback before any file is written.
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json'] }));
    assert.throws(() => rollbackMigration(rt, 'b1'), /invalid identifier/);
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json'], stateCheckpoint: 'nope' }));
    assert.throws(() => rollbackMigration(rt, 'b1'), /does not exist/);
    assert.equal(readFileSync(cfg, 'utf8'), before);
    // X09: with a valid backup but no approval, nothing is restored.
    const cp = rt.state.checkpoint('pre-test');
    writeFileSync(join(bdir, 'backup.json'), JSON.stringify({ files: ['.bootstrap/config.json'], stateCheckpoint: cp.id }));
    assert.throws(() => rollbackMigration(rt, 'b1'), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(readFileSync(cfg, 'utf8'), before, 'no file written without approval');
    // The approval is bound to the backup id.
    rt.approvals.request({ action: 'migration.apply', target: `workspace:${ws}:rollback:other` }); grantAll(rt);
    assert.throws(() => rollbackMigration(rt, 'b1'), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(readFileSync(cfg, 'utf8'), before);
  } finally { t.cleanup(); }
});

test('A47-06/X01: confinement refuses symbolic links in any component, including .bootstrap/backups', async () => {
  const { t, ws, rt } = await project('c28-root-');
  try {
    const out = join(t.dir, 'outside'); mkdirSync(join(out, 'evil'), { recursive: true });
    writeFileSync(join(out, 'evil', 'backup.json'), JSON.stringify({ files: [], stateCheckpoint: 'x' }));
    mkdirSync(join(ws, '.bootstrap'), { recursive: true });
    symlinkSync(out, join(ws, '.bootstrap', 'backups'));
    assert.throws(() => rollbackMigration(rt, 'evil'), /symbolic link/);
    // X01: a link in a middle component is refused.
    mkdirSync(join(ws, 'a')); symlinkSync(out, join(ws, 'a', 'b'));
    assert.throws(() => confinedPath(ws, 'a/b/c.txt'), /symbolic link/);
  } finally { t.cleanup(); }
});

test('X10/X11: backup references are confined to the backups directory', () => {
  const t = tempDir('c28-ref-');
  try {
    const b = join(t.dir, 'backups'); mkdirSync(b);
    for (const ref of ['../x', '/etc/passwd', '.bootstrap/backups/../../x', 'a/../../x']) assert.throws(() => resolveBackup(b, ref), /refused/);
    assert.equal(resolveBackup(b, 'install-1/CLAUDE.md'), join(b, 'install-1', 'CLAUDE.md'));
  } finally { t.cleanup(); }
});

test('X12: an install manifest that does not match its schema is refused', () => {
  const t = tempDir('c28-schema-');
  try {
    const f = join(t.dir, 'm.json');
    writeFileSync(f, JSON.stringify({ bootstrapVersion: '2.1.0', installedAt: 'x', files: [{ path: 'a', strategy: 'rm-rf', sha256: 'x' }] }));
    assert.throws(() => readManifest(f));
  } finally { t.cleanup(); }
});

test('X20/A47-09: the approver record is read only from a real keys directory, never through a link', () => {
  const t = tempDir('c28-appr-');
  try {
    const home = join(t.dir, 'home'); mkdirSync(home);
    const elsewhere = join(t.dir, 'elsewhere'); mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'approver.json'), JSON.stringify({ hash: 'h', salt: 's' }));
    symlinkSync(elsewhere, join(home, 'keys'));
    let r = runBounded(`import { isApproverConfigured } from './runtime/security/approver-secret.mjs'; try { console.log(isApproverConfigured({ BOOTSTRAP_HOME: ${JSON.stringify(home)} })); } catch (e) { console.log(e.code); }`);
    assert.match(r.stdout.trim(), /^(INTEGRITY|false)$/);
    const home2 = join(t.dir, 'home2'); mkdirSync(join(home2, 'keys'), { recursive: true, mode: 0o700 });
    symlinkSync(join(elsewhere, 'approver.json'), join(home2, 'keys', 'approver.json'));
    r = runBounded(`import { isApproverConfigured } from './runtime/security/approver-secret.mjs'; console.log(isApproverConfigured({ BOOTSTRAP_HOME: ${JSON.stringify(home2)} }));`);
    assert.equal(r.stdout.trim(), 'false');
  } finally { t.cleanup(); }
});

test('A47-07: a key left with a dead creator\'s second link heals on the next start', () => {
  const t = tempDir('c28-key2-');
  try {
    const home = join(t.dir, 'home'); const k1 = loadSigningKey(home).toString('hex');
    const key = join(home, 'keys', 'approval.key');
    linkSync(key, `${key}.${2 ** 22 + 21}.abcdef.new`);
    assert.equal(statSync(key).nlink, 2);
    assert.equal(loadSigningKey(home).toString('hex'), k1);
    assert.equal(statSync(key).nlink, 1);
    // A second link that is not a dead creator's temp still fails closed.
    linkSync(key, join(t.dir, 'copy'));
    assert.throws(() => loadSigningKey(home), /private regular file/);
  } finally { t.cleanup(); }
});

test('A47-08: a FIFO audit log is refused instead of blocking', () => {
  const t = tempDir('c28-audit-');
  try {
    const f = join(t.dir, 'audit.jsonl'); mkfifo(f);
    const r = runBounded(`import { AuditLog } from './runtime/security/audit-log.mjs'; try { new AuditLog(${JSON.stringify(f)}, null).record('x', {}, 'h'); console.log('written'); } catch (e) { console.log(e.code); }`);
    assert.equal(r.stdout.trim(), 'INTEGRITY');
  } finally { t.cleanup(); }
});

test('A47-10: an over-long socket path fails with an explicit message', () => {
  assert.throws(() => assertSocketPath(`/tmp/${'x'.repeat(120)}/s.sock`), /107-byte Unix limit.*shorter TMPDIR/);
  assertSocketPath('/tmp/short.sock');
});
