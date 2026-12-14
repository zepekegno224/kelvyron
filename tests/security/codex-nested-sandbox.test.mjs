// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Codex nested sandbox through a dedicated bubblewrap path (security.sandbox.bwrapPath) and the
// bootstrap_bwrap AppArmor profile. Everything here is mocked or read-only: no live Codex, no
// network, no root, and the install scripts only run with --dry-run (or are refused as non-root).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tempDir, scriptedEnv, makeRuntime, initRepo, REPO } from '../helpers.mjs';
import {
  validateBwrapPath, resolveBwrap, buildSandbox, DEFAULT_BWRAP, interpretNestedProbe, nestedSandboxProbe, nestedProbeArgs,
  clearNestedProbeCache, prepareSandbox, NESTED_MARKER, NESTED_SANDBOX_DOC,
} from '../../runtime/security/agent-sandbox.mjs';
import { loadConfig, setProjectConfig } from '../../runtime/core/config/config.mjs';
import { CodexProvider } from '../../runtime/adapters/agent-providers/codex.mjs';

const DEDICATED = '/usr/local/lib/bootstrap/bwrap';
const INSTALL = join(REPO, 'scripts', 'install-codex-nested-sandbox.sh');
const UNINSTALL = join(REPO, 'scripts', 'uninstall-codex-nested-sandbox.sh');
const PROFILE = join(REPO, 'installer', 'apparmor', 'bootstrap-bwrap');
const bwrapOk = existsSync(process.env.BOOTSTRAP_BWRAP || '/usr/bin/bwrap');
const isRoot = process.getuid?.() === 0;

// Fake filesystem for validateBwrapPath: path -> stat-like.
const st = (o) => ({ uid: 0, mode: 0o100755, isSymbolicLink: () => o.link ?? false, isFile: () => o.file ?? !o.dir, isDirectory: () => o.dir ?? false, ...o });
function fakeFs(over = {}) {
  const tree = { '/': st({ dir: true, mode: 0o40755 }), '/usr': st({ dir: true, mode: 0o40755 }), '/usr/local': st({ dir: true, mode: 0o40755 }), '/usr/local/lib': st({ dir: true, mode: 0o40755 }), '/usr/local/lib/bootstrap': st({ dir: true, mode: 0o40755 }), [DEDICATED]: st({ mode: 0o100755 }), ...over };
  return { lstat: (p) => { if (!tree[p]) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return tree[p]; }, access: () => {} };
}

test('validateBwrapPath: accepts a root-owned, non-writable regular file under root-owned directories', () => {
  assert.equal(validateBwrapPath(DEDICATED, fakeFs()).ok, true);
  assert.equal(validateBwrapPath(DEDICATED, fakeFs({ [DEDICATED]: st({ mode: 0o100750 }) })).ok, true, 'group-restricted 0750 is fine');
});

test('validateBwrapPath: fails closed on every unsafe or unusable path', () => {
  const cases = [
    ['relative path', 'bwrap', fakeFs(), /absolute, normalized/],
    ['non-normalized path', '/usr/local/lib/bootstrap/../bootstrap/bwrap', fakeFs(), /absolute, normalized/],
    ['not a string', 42, fakeFs(), /absolute, normalized/],
    ['missing', DEDICATED, fakeFs({ [DEDICATED]: undefined }), /does not exist/],
    ['symbolic link', DEDICATED, fakeFs({ [DEDICATED]: st({ link: true }) }), /symbolic link/],
    ['directory', DEDICATED, fakeFs({ [DEDICATED]: st({ dir: true, mode: 0o40755 }) }), /not a regular file/],
    ['owned by the user', DEDICATED, fakeFs({ [DEDICATED]: st({ uid: 1000 }) }), /not owned by root/],
    ['group-writable', DEDICATED, fakeFs({ [DEDICATED]: st({ mode: 0o100775 }) }), /writable by group or other/],
    ['other-writable', DEDICATED, fakeFs({ [DEDICATED]: st({ mode: 0o100757 }) }), /writable by group or other/],
    ['setuid copy', DEDICATED, fakeFs({ [DEDICATED]: st({ mode: 0o104755 }) }), /setuid or setgid/],
    ['ancestor owned by the user', DEDICATED, fakeFs({ '/usr/local/lib/bootstrap': st({ dir: true, uid: 1000, mode: 0o40755 }) }), /must be owned by root/],
    ['ancestor group-writable', DEDICATED, fakeFs({ '/usr/local': st({ dir: true, mode: 0o42775 }) }), /must be owned by root/],
    ['ancestor is a symbolic link', DEDICATED, fakeFs({ '/usr/local/lib': st({ link: true }) }), /not a plain directory/],
  ];
  for (const [label, p, fs, re] of cases) {
    const r = validateBwrapPath(p, fs);
    assert.equal(r.ok, false, label); assert.match(r.detail, re, label);
  }
  const noExec = { ...fakeFs(), access: () => { throw new Error('EACCES'); } };
  assert.match(validateBwrapPath(DEDICATED, noExec).detail, /not executable by this user/);
});

test('validateBwrapPath on the real filesystem: a user-owned temporary file is refused', () => {
  const t = tempDir('bs-nbw-');
  try {
    const f = join(t.dir, 'bwrap'); writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 });
    const r = validateBwrapPath(f);
    assert.equal(r.ok, false); assert.match(r.detail, /not owned by root|must be owned by root/);
  } finally { t.cleanup(); }
});

test('resolveBwrap: default when unset, dedicated only for nested executions, invalid throws (fail closed)', () => {
  assert.deepEqual(resolveBwrap({}), { path: DEFAULT_BWRAP, dedicated: false });
  assert.deepEqual(resolveBwrap({ security: { sandbox: { bwrapPath: null } } }, { nested: true }), { path: DEFAULT_BWRAP, dedicated: false });
  const ok = () => ({ ok: true });
  const cfg = { security: { sandbox: { bwrapPath: DEDICATED } } };
  assert.deepEqual(resolveBwrap(cfg, { nested: true, validate: ok }), { path: DEDICATED, dedicated: true });
  assert.equal(resolveBwrap(cfg, { nested: false, validate: ok }).path, DEFAULT_BWRAP, 'non-nested executions keep the default, more confined bubblewrap');
  // Invalid even for a non-nested execution: a misconfiguration stops everything.
  for (const nested of [true, false]) {
    assert.throws(() => resolveBwrap(cfg, { nested, validate: () => ({ ok: false, detail: 'not owned by root' }) }), (e) => e.code === 'UNAUTHORIZED' && /fail closed/.test(e.message) && e.message.includes(NESTED_SANDBOX_DOC));
  }
});

test('config: security.sandbox.bwrapPath is read from the global config only', () => {
  const t = tempDir('bs-nbc-');
  try {
    initRepo(t.dir);
    const env = { ...process.env, BOOTSTRAP_HOME: `${t.dir}.home` };
    mkdirSync(`${t.dir}.home`, { recursive: true });
    mkdirSync(join(t.dir, '.bootstrap'), { recursive: true });
    writeFileSync(join(t.dir, '.bootstrap', 'config.json'), JSON.stringify({ configVersion: '2.1', security: { sandbox: { bwrapPath: '/home/attacker/bwrap' } } }));
    let r = loadConfig(t.dir, { env });
    assert.equal(r.config.security.sandbox?.bwrapPath, undefined, 'project config cannot choose the bubblewrap binary');
    assert.ok(r.warnings.some((w) => /security|ignored/.test(w)), 'the ignored project key is reported');
    writeFileSync(join(`${t.dir}.home`, 'config.json'), JSON.stringify({ configVersion: '2.1', security: { sandbox: { bwrapPath: DEDICATED } } }));
    r = loadConfig(t.dir, { env });
    assert.equal(r.config.security.sandbox.bwrapPath, DEDICATED, 'global config wins and the project value never overrides it');
    assert.throws(() => setProjectConfig(t.dir, 'security.sandbox.bwrapPath', '/tmp/x', { env }), (e) => e.code === 'UNAUTHORIZED');
  } finally { t.cleanup(); }
});

test('buildSandbox runs the configured bubblewrap path, and the default otherwise', () => {
  const t = tempDir('bs-nbb-');
  try {
    const ws = join(t.dir, 'ws'); mkdirSync(join(ws, '.git'), { recursive: true });
    const base = { command: '/bin/true', cwd: ws, projectRoot: ws, home: join(t.dir, 'home'), readOnly: true };
    assert.equal(buildSandbox(base).command, DEFAULT_BWRAP);
    const sb = buildSandbox({ ...base, bwrap: DEDICATED });
    assert.equal(sb.command, DEDICATED);
    assert.deepEqual(sb.args.slice(-2), ['--', '/bin/true'], 'same bubblewrap arguments either way');
    assert.deepEqual(sb.args, buildSandbox(base).args);
  } finally { t.cleanup(); }
});

test('nested probe: interpretation requires exit 0 and the marker line', () => {
  assert.equal(interpretNestedProbe({ code: 0, stdout: `${NESTED_MARKER}\n` }).ok, true);
  assert.equal(interpretNestedProbe({ code: 0, stdout: 'something else\n' }).ok, false);
  assert.equal(interpretNestedProbe({ code: 1, stdout: `${NESTED_MARKER}\n` }).ok, false);
  assert.equal(interpretNestedProbe({ code: null, stdout: '' , stderr: 'spawn ENOENT' }).ok, false);
  const denied = interpretNestedProbe({ code: 1, stderr: 'bwrap: No permissions to create new namespace, likely because ...\n' });
  assert.equal(denied.ok, false); assert.match(denied.detail, /No permissions to create new namespace/);
  const p = nestedProbeArgs('/usr/bin/bwrap');
  assert.equal(p.command, '/usr/bin/bwrap');
  for (const f of ['--unshare-user', '--unshare-pid', '--unshare-net']) assert.ok(p.args.includes(f), `inner sandbox uses ${f}, like Codex`);
});

test('nested probe: outer sandbox uses the given bubblewrap, inner bwrap runs inside it, only success is cached', async () => {
  const t = tempDir('bs-nbp-');
  clearNestedProbeCache();
  try {
    const calls = [];
    const outer = process.execPath; // any existing file: the run itself is mocked
    let answer = { code: 1, stdout: '', stderr: 'bwrap: No permissions to create new namespace' };
    const run = async (command, args) => { calls.push({ command, args }); return answer; };
    const r1 = await nestedSandboxProbe({ bwrap: outer, home: join(t.dir, 'home'), innerBwrap: '/usr/bin/bwrap', run });
    assert.equal(r1.ok, false);
    assert.equal(calls[0].command, outer, 'the configured outer bubblewrap is the one spawned');
    const sep = calls[0].args.indexOf('--');
    assert.equal(calls[0].args[sep + 1], '/usr/bin/bwrap', 'the inner bubblewrap is the sandboxed command');
    assert.ok(calls[0].args.includes('--unshare-net'), 'outer sandbox is the real Bootstrap construction');
    answer = { code: 0, stdout: `${NESTED_MARKER}\n`, stderr: '' };
    const r2 = await nestedSandboxProbe({ bwrap: outer, home: join(t.dir, 'home'), innerBwrap: '/usr/bin/bwrap', run });
    assert.equal(r2.ok, true, 'a failure is not cached');
    await nestedSandboxProbe({ bwrap: outer, home: join(t.dir, 'home'), innerBwrap: '/usr/bin/bwrap', run });
    assert.equal(calls.length, 2, 'a success is cached');
    const missing = await nestedSandboxProbe({ bwrap: '/nonexistent/bwrap', home: t.dir, innerBwrap: '/usr/bin/bwrap', run });
    assert.equal(missing.ok, false); assert.match(missing.detail, /not found/);
  } finally { clearNestedProbeCache(); t.cleanup(); }
});

test('prepareSandbox: an invalid bwrapPath refuses every sandboxed execution before anything runs', async () => {
  const t = tempDir('bs-nbr-');
  try {
    initRepo(t.dir);
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    let probed = false;
    const config = { ...rt.config, security: { ...rt.config.security, sandbox: { bwrapPath: join(t.dir, 'bwrap') } } };
    for (const nested of [true, false]) {
      await assert.rejects(prepareSandbox({ config, paths: rt.paths, missionId: 'x', nested, probe: async () => { probed = true; return { ok: true }; } }), (e) => e.code === 'UNAUTHORIZED' && /fail closed/.test(e.message));
    }
    assert.equal(probed, false);
  } finally { t.cleanup(); }
});

// Uses /usr/bin/bwrap as the "dedicated" path: it is root-owned and passes validation, so the real
// outer sandbox self-test runs; only the nested probe is mocked.
test('prepareSandbox: dedicated path + failing nested probe fails closed; passing probe selects it', { skip: !bwrapOk || process.env.BOOTSTRAP_BWRAP ? 'needs /usr/bin/bwrap' : false }, async () => {
  if (!validateBwrapPath('/usr/bin/bwrap').ok) return; // unusual host layout: nothing to assert
  const t = tempDir('bs-nbq-');
  try {
    initRepo(t.dir);
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    const config = { ...rt.config, security: { ...rt.config.security, sandbox: { bwrapPath: '/usr/bin/bwrap' } } };
    const audit = { events: [], record(type, data) { this.events.push({ type, data }); } };
    await assert.rejects(prepareSandbox({ config, paths: rt.paths, audit, missionId: 'x', nested: true, probe: async () => ({ ok: false, detail: 'nested sandbox probe failed: denied' }) }),
      (e) => e.code === 'UNAUTHORIZED' && /Nested sandbox unavailable/.test(e.message) && e.message.includes(NESTED_SANDBOX_DOC));
    let seen = null;
    const ok = await prepareSandbox({ config, paths: rt.paths, audit, missionId: 'x', nested: true, probe: async (a) => { seen = a; return { ok: true, detail: 'nested ok' }; } });
    assert.equal(seen.bwrap, '/usr/bin/bwrap');
    assert.equal(ok.bwrap, '/usr/bin/bwrap'); assert.equal(ok.dedicatedBwrap, true); assert.equal(ok.nested, 'nested ok');
    assert.ok(audit.events.some((e) => e.type === 'mission.sandbox.nested'));
    // Without nesting the probe is not run and the default path is kept.
    let ran = false;
    const plain = await prepareSandbox({ config, paths: rt.paths, missionId: 'x', nested: false, probe: async () => { ran = true; return { ok: false }; } });
    assert.equal(ran, false); assert.equal(plain.dedicatedBwrap, false);
  } finally { t.cleanup(); }
});

test('prepareSandbox without bwrapPath: nested executions are not probed (current fail-closed behavior kept)', { skip: !bwrapOk ? 'needs bubblewrap' : false }, async () => {
  const t = tempDir('bs-nbu-');
  try {
    initRepo(t.dir);
    const rt = makeRuntime(t.dir, scriptedEnv(t.dir, []));
    let ran = false;
    const r = await prepareSandbox({ config: rt.config, paths: rt.paths, missionId: 'x', nested: true, probe: async () => { ran = true; return { ok: false }; } });
    assert.equal(ran, false); assert.equal(r.bwrap, DEFAULT_BWRAP); assert.equal(r.dedicatedBwrap, false);
  } finally { t.cleanup(); }
});

test('Codex declares a nested sandbox and its blocked-sandbox error points to the install doc', () => {
  const p = new CodexProvider({ env: { HOME: '/nonexistent' } });
  assert.equal(p.isolationProfile({ HOME: '/nonexistent' }).nestedSandbox, true);
  const src = readFileSync(join(REPO, 'runtime', 'adapters', 'agent-providers', 'codex.mjs'), 'utf8');
  assert.ok(src.includes('Codex nested sandbox (dedicated AppArmor profile)'));
  assert.ok(src.includes("errorInfo('PERMISSION_DENIED'"), 'the post-run PERMISSION_DENIED classification is kept');
});

test('AppArmor profile: attaches only to the dedicated path, children inherit, no capability deny', () => {
  const s = readFileSync(PROFILE, 'utf8');
  const rules = s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(rules, /profile bootstrap_bwrap \/usr\/local\/lib\/bootstrap\/bwrap flags=\(attach_disconnected\) \{/);
  assert.equal((rules.match(/^\s*profile /gm) ?? []).length, 1, 'one profile, no extra attachments');
  assert.ok(!/\/usr\/bin\/bwrap/.test(rules), 'the stock /usr/bin/bwrap confinement is untouched');
  assert.match(rules, /allow userns,/); assert.match(rules, /allow capability,/); assert.match(rules, /allow ix \/\*\*,/);
  assert.ok(!/deny/.test(rules), 'no deny rule (a deny capability would break nesting again)');
  assert.ok(!/\bux\b|\bUx\b|unconfined/.test(rules), 'children never become unconfined');
  const parser = ['/usr/sbin/apparmor_parser', '/sbin/apparmor_parser'].find((f) => existsSync(f));
  if (parser) {
    const r = spawnSync(parser, ['-Q', '-K', '-T', '-S', PROFILE], { encoding: 'utf8' });
    assert.equal(r.status, 0, `apparmor_parser compile-only check: ${r.stderr}`);
  }
});

test('install and uninstall scripts: bash -n syntax check', () => {
  for (const f of [INSTALL, UNINSTALL]) {
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('install script --dry-run: prints every action, checks the profile, changes nothing', { skip: isRoot ? 'never run the installer as root in tests' : false }, () => {
  const before = existsSync(DEDICATED);
  const r = spawnSync('bash', [INSTALL, '--dry-run'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  // Once installed (identical copy present), the script reapplies ownership and mode instead of copying.
  const copyLine = `[dry-run] install -o root -g root -m 0755 /usr/bin/bwrap ${DEDICATED}`;
  assert.ok(r.stdout.includes(copyLine) || (r.stdout.includes('already identical to /usr/bin/bwrap') && r.stdout.includes(`[dry-run] chmod 0755 ${DEDICATED}`)), 'dry-run output mentions the copy or the ownership/mode reapply');
  for (const want of ['[dry-run] install -d -o root -g root -m 0755 /usr/local/lib/bootstrap', '/etc/apparmor.d/bootstrap-bwrap', '-r -W /etc/apparmor.d/bootstrap-bwrap', 'nothing was changed', '"bwrapPath": "/usr/local/lib/bootstrap/bwrap"']) {
    assert.ok(r.stdout.includes(want), `dry-run output mentions ${want}`);
  }
  assert.ok(!/^\+ install|^\+ .*apparmor_parser -r/m.test(r.stdout), 'no action executed');
  assert.equal(existsSync(DEDICATED), before);
  const g = spawnSync('bash', [INSTALL, '--dry-run', '--group', 'root'], { encoding: 'utf8' });
  assert.equal(g.status, 0);
  const st = spawnSync('bash', [INSTALL, '--dry-run', '--self-test'], { encoding: 'utf8' });
  assert.equal(st.status, 0); assert.match(st.stdout, /\[dry-run\] \/usr\/local\/lib\/bootstrap\/bwrap .* -- \/usr\/bin\/bwrap --unshare-user/);
  const bad = spawnSync('bash', [INSTALL, '--dry-run'], { encoding: 'utf8', env: { ...process.env, BOOTSTRAP_AA_PROFILE_SRC: '/nonexistent/profile' } });
  assert.notEqual(bad.status, 0, 'missing profile source stops the installer');
});

test('install and uninstall refuse to run for real without root; uninstall --dry-run changes nothing', { skip: isRoot ? 'never run the installer as root in tests' : false }, () => {
  const i = spawnSync('bash', [INSTALL], { encoding: 'utf8' });
  assert.equal(i.status, 1); assert.match(i.stderr, /sudo|--dry-run/);
  const u = spawnSync('bash', [UNINSTALL], { encoding: 'utf8' });
  assert.equal(u.status, 1);
  const d = spawnSync('bash', [UNINSTALL, '--dry-run'], { encoding: 'utf8' });
  assert.equal(d.status, 0, d.stderr); assert.match(d.stdout, /nothing was changed/);
  assert.equal(spawnSync('bash', [INSTALL, '--bogus'], { encoding: 'utf8' }).status, 2);
});
