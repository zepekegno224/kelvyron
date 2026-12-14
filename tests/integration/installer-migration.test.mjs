// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, writeTree, bareEnv, makeRuntime, grantAll, initRepo, HUMAN } from '../helpers.mjs';
import { Installer } from '../../installer/installer.mjs';
import { loadManifest, writeManifest } from '../../installer/manifest.mjs';
import { sha256 } from '../../runtime/core/util/ids.mjs';
import { planMigration, applyMigration, rollbackMigration, detectVersion } from '../../installer/migration/migration.mjs';

const read = (d, p) => readFileSync(join(d, p), 'utf8');

async function workspace() {
  const t = tempDir();
  initRepo(t.dir, {
    'CLAUDE.md': '# My rules\n\nAlways use tabs.\n',
    'AGENTS.md': '# Agent notes\n\nKeep it simple.\n',
    '.claude/settings.json': { permissions: { allow: ['Bash(npm test)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-hook.sh' }] }] } },
    '.claude/skills/mine/SKILL.md': 'mine',
  });
  const pre = join(t.dir, '.git/hooks/pre-commit');
  writeFileSync(pre, '#!/bin/sh\necho user hook\n'); chmodSync(pre, 0o755);
  const rt = makeRuntime(t.dir, bareEnv(t.dir));
  await rt.orchestrator.init({ mode: 'PROJECT_MODE' });
  return { ...t, rt, pre };
}

test('installer: inspect and preview are read-only and report conflicts', async () => {
  const s = await workspace();
  try {
    const before = ['CLAUDE.md', 'AGENTS.md', '.claude/settings.json'].map((p) => read(s.dir, p));
    const inst = new Installer(s.rt);
    const insp = inst.inspect();
    assert.deepEqual(insp.instructions.sort(), ['AGENTS.md', 'CLAUDE.md']);
    assert.ok(insp.gitHooks.includes('pre-commit'));
    const plan = inst.plan({ claudeCode: true, codex: true, gitHooks: true });
    const byPath = Object.fromEntries(plan.items.map((i) => [i.path, i]));
    assert.equal(byPath['CLAUDE.md'].action, 'append-block');
    assert.equal(byPath['.claude/settings.json'].action, 'merge-json');
    assert.equal(byPath['.git/hooks/pre-commit'].action, 'skip');
    assert.match(byPath['.git/hooks/pre-commit'].conflict, /will not replace/);
    assert.equal(byPath['.git/hooks/pre-push'].action, 'create');
    assert.deepEqual(['CLAUDE.md', 'AGENTS.md', '.claude/settings.json'].map((p) => read(s.dir, p)), before);
  } finally { s.cleanup(); }
});

test('installer: the skill installed under its former name is replaced by the kelvyron skill only when unchanged; a changed one is kept', async () => {
  for (const changed of [false, true]) {
    const s = await workspace();
    try {
      const OLD = '.claude/skills/bootstrap-orchestrator/SKILL.md';
      const oldText = '---\nname: bootstrap-orchestrator\n---\nold skill\n';
      writeTree(s.dir, { [OLD]: oldText });
      // As an installation from before the rename recorded it.
      const m = loadManifest(s.rt.paths).manifest ?? { bootstrapVersion: 'old', installedAt: 'x', files: [] };
      writeManifest(s.rt.paths.installManifest, { ...m, files: [...m.files, { path: OLD, strategy: 'create', sha256: sha256(oldText), backup: null }] });
      if (changed) writeFileSync(join(s.dir, OLD), `${oldText}my own notes\n`);
      const inst = new Installer(s.rt);
      const planned = inst.plan({ claudeCode: true }).items.find((i) => i.path === OLD);
      assert.equal(planned.action, changed ? 'skip' : 'remove');
      s.rt.approvals.request({ action: 'install.apply', target: `workspace:${s.dir}` }); grantAll(s.rt);
      const r = inst.apply({ claudeCode: true });
      assert.equal(r.verification.status, 'PASS', JSON.stringify(r.verification));
      assert.ok(existsSync(join(s.dir, '.claude/skills/kelvyron/SKILL.md')));
      assert.match(read(s.dir, '.claude/skills/kelvyron/SKILL.md'), /^name: kelvyron$/m);
      assert.equal(read(s.dir, '.claude/skills/mine/SKILL.md'), 'mine', 'other skills untouched');
      if (changed) {
        assert.equal(read(s.dir, OLD), `${oldText}my own notes\n`, 'a changed skill is never removed');
      } else {
        assert.equal(existsSync(join(s.dir, OLD)), false);
        assert.equal(existsSync(join(s.dir, '.claude/skills/bootstrap-orchestrator')), false, 'its empty directory is removed');
        assert.equal(readFileSync(join(r.backupDir, OLD), 'utf8'), oldText, 'backed up first');
        assert.ok(!loadManifest(s.rt.paths).manifest.files.some((f) => f.path === OLD));
        // An uninstall does not bring the former skill back.
        s.rt.approvals.request({ action: 'install.uninstall', target: `workspace:${s.dir}` }); grantAll(s.rt);
        inst.uninstall();
        assert.equal(existsSync(join(s.dir, OLD)), false);
      }
    } finally { s.cleanup(); }
  }
});

test('installer: an installation from before the rename is updated (block under the former markers, unchanged hook and skill); a file changed since is kept and reported', async () => {
  for (const changed of [false, true]) {
    const s = await workspace();
    try {
      const HOOK = '.git/hooks/pre-push'; const SKILL = '.claude/skills/kelvyron/SKILL.md';
      const oldHook = '#!/bin/sh\n# Bootstrap Orchestrator pre-push hook\nexec node "/old/hooks/orchestrator-guard.mjs" pre-push "$@"\n';
      const oldSkill = '---\nname: kelvyron\n---\nold text\n';
      const oldBlock = '<!-- BEGIN BOOTSTRAP ORCHESTRATOR (managed block) -->\n## Bootstrap Orchestrator\n\nold block\n<!-- END BOOTSTRAP ORCHESTRATOR -->\n';
      writeTree(s.dir, { [SKILL]: oldSkill, 'CLAUDE.md': `# My rules\n\nAlways use tabs.\n\n${oldBlock}` });
      writeFileSync(join(s.dir, HOOK), oldHook); chmodSync(join(s.dir, HOOK), 0o755);
      // As the installation before the rename recorded it, in the protected manifest.
      writeManifest(s.rt.paths.installManifest, { bootstrapVersion: '2.1.0', installedAt: 'x', files: [
        { path: HOOK, strategy: 'chain-hook', sha256: sha256(oldHook), backup: null },
        { path: SKILL, strategy: 'create', sha256: sha256(oldSkill), backup: null },
      ] });
      if (changed) { writeFileSync(join(s.dir, HOOK), `${oldHook}echo mine\n`); writeFileSync(join(s.dir, SKILL), `${oldSkill}my notes\n`); }
      const inst = new Installer(s.rt);
      const byPath = Object.fromEntries(inst.plan({ claudeCode: true, gitHooks: true }).items.map((i) => [i.path, i]));
      assert.equal(byPath['CLAUDE.md'].action, 'update-block', 'the block under the former markers is ours');
      assert.equal(byPath[HOOK].action, changed ? 'skip' : 'update');
      assert.equal(byPath[SKILL].action, changed ? 'skip' : 'update');
      if (changed) assert.ok(byPath[HOOK].conflict && byPath[SKILL].conflict, 'a changed file is reported');
      s.rt.approvals.request({ action: 'install.apply', target: `workspace:${s.dir}` }); s.rt.approvals.request({ action: 'git.hooks.install', target: `workspace:${s.dir}` }); grantAll(s.rt);
      const r = inst.apply({ claudeCode: true, gitHooks: true });
      const claude = read(s.dir, 'CLAUDE.md');
      assert.ok(claude.startsWith('# My rules\n\nAlways use tabs.'), 'user content preserved');
      assert.match(claude, /BEGIN KELVYRON \(managed block\)/); assert.doesNotMatch(claude, /BOOTSTRAP ORCHESTRATOR|old block/);
      if (changed) {
        assert.equal(read(s.dir, HOOK), `${oldHook}echo mine\n`, 'a changed hook is never overwritten');
        assert.equal(read(s.dir, SKILL), `${oldSkill}my notes\n`, 'a changed skill is never overwritten');
      } else {
        assert.match(read(s.dir, HOOK), /KELVYRON pre-push hook/); assert.doesNotMatch(read(s.dir, HOOK), /\/old\//);
        assert.match(read(s.dir, SKILL), /^name: kelvyron$/m); assert.doesNotMatch(read(s.dir, SKILL), /old text/);
        assert.equal(readFileSync(join(r.backupDir, HOOK), 'utf8'), oldHook, 'backed up first');
        assert.equal(r.verification.status, 'PASS', JSON.stringify(r.verification));
      }
      // Uninstall removes the block whatever its markers were.
      s.rt.approvals.request({ action: 'install.uninstall', target: `workspace:${s.dir}` }); grantAll(s.rt);
      inst.uninstall();
      assert.equal(read(s.dir, 'CLAUDE.md'), '# My rules\n\nAlways use tabs.\n');
    } finally { s.cleanup(); }
  }
});

test('installer: uninstall removes a block left under the former markers', async () => {
  const s = await workspace();
  try {
    const oldBlock = '<!-- BEGIN BOOTSTRAP ORCHESTRATOR (managed block) -->\nold\n<!-- END BOOTSTRAP ORCHESTRATOR -->\n';
    writeTree(s.dir, { 'CLAUDE.md': `# My rules\n\nAlways use tabs.\n\n${oldBlock}` });
    writeManifest(s.rt.paths.installManifest, { bootstrapVersion: '2.1.0', installedAt: 'x', files: [{ path: 'CLAUDE.md', strategy: 'append-block', sha256: 'x', backup: null }] });
    const inst = new Installer(s.rt);
    assert.equal(inst.verify().status, 'PASS', 'the former block counts as the KELVYRON block');
    s.rt.approvals.request({ action: 'install.uninstall', target: `workspace:${s.dir}` }); grantAll(s.rt);
    inst.uninstall();
    assert.equal(read(s.dir, 'CLAUDE.md'), '# My rules\n\nAlways use tabs.\n');
  } finally { s.cleanup(); }
});

test('installer: requires approval, preserves existing configuration, is idempotent and reversible', async () => {
  const s = await workspace();
  try {
    const inst = new Installer(s.rt);
    assert.throws(() => inst.apply({ claudeCode: true, codex: true, gitHooks: true }), (e) => e.code === 'UNAUTHORIZED');
    s.rt.approvals.request({ action: 'install.apply', target: `workspace:${s.dir}` });
    s.rt.approvals.request({ action: 'git.hooks.install', target: `workspace:${s.dir}` });
    grantAll(s.rt);
    const r = inst.apply({ claudeCode: true, codex: true, gitHooks: true });
    assert.equal(r.verification.status, 'PASS', JSON.stringify(r.verification));
    const claude = read(s.dir, 'CLAUDE.md');
    assert.ok(claude.startsWith('# My rules\n\nAlways use tabs.'), 'user content preserved first');
    assert.match(claude, /BEGIN KELVYRON \(managed block\)/);
    assert.match(read(s.dir, 'AGENTS.md'), /Keep it simple[\s\S]*BEGIN KELVYRON/);
    const settings = JSON.parse(read(s.dir, '.claude/settings.json'));
    assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)'] });
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'my-own-hook.sh');
    assert.equal(read(s.dir, '.claude/skills/mine/SKILL.md'), 'mine');
    assert.ok(existsSync(join(s.dir, '.claude/skills/kelvyron/SKILL.md')));
    assert.equal(readFileSync(s.pre, 'utf8'), '#!/bin/sh\necho user hook\n', 'existing git hook untouched');
    assert.ok(existsSync(join(s.dir, '.git/hooks/pre-push')));
    assert.ok(existsSync(join(r.backupDir, 'CLAUDE.md')));
    // idempotent
    s.rt.approvals.request({ action: 'install.apply', target: `workspace:${s.dir}` }); s.rt.approvals.request({ action: 'git.hooks.install', target: `workspace:${s.dir}` }); grantAll(s.rt);
    const again = inst.apply({ claudeCode: true, codex: true, gitHooks: true });
    assert.equal(again.applied.length, 0);
    assert.equal((read(s.dir, 'CLAUDE.md').match(/BEGIN KELVYRON/g) ?? []).length, 1);
    // uninstall
    s.rt.approvals.request({ action: 'install.uninstall', target: `workspace:${s.dir}` }); grantAll(s.rt);
    const u = inst.uninstall();
    assert.ok(u.restored.length >= 5);
    assert.equal(read(s.dir, 'CLAUDE.md'), '# My rules\n\nAlways use tabs.\n');
    assert.equal(read(s.dir, 'AGENTS.md'), '# Agent notes\n\nKeep it simple.\n');
    const after = JSON.parse(read(s.dir, '.claude/settings.json'));
    assert.deepEqual(after, { permissions: { allow: ['Bash(npm test)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-hook.sh' }] }] } });
    assert.ok(!existsSync(join(s.dir, '.git/hooks/pre-push')));
    assert.equal(readFileSync(s.pre, 'utf8'), '#!/bin/sh\necho user hook\n');
  } finally { s.cleanup(); }
});

test('installer: invalid JSON settings are never modified', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, { '.claude/settings.json': '{ broken' });
    const rt = makeRuntime(t.dir, bareEnv(t.dir));
    const plan = new Installer(rt).plan({ claudeCode: true });
    assert.equal(plan.items.find((i) => i.path === '.claude/settings.json').action, 'skip');
  } finally { t.cleanup(); }
});

test('migration v2 -> current format: detection, read-only preview, approval, apply, validation, rollback', async () => {
  const t = tempDir();
  try {
    writeTree(t.dir, {
      '.bootstrap/config.json': { configVersion: '2.0', mode: 'startup', maxParallel: 3, customFlag: true, security: { preAuthorized: ['git.push'] } },
      '.bootstrap/tasks.json': [{ id: 1, title: 'Write brief', status: 'done' }, { id: 2, title: 'Interview farmers', status: 'todo' }, { id: 3, title: 'Odd', status: 'weird' }],
    });
    assert.equal(detectVersion(t.dir).version, '2.0');
    const cfgBefore = read(t.dir, '.bootstrap/config.json');
    const plan = planMigration(t.dir);
    assert.equal(plan.compatible, true);
    assert.deepEqual(plan.steps.map((x) => x.kind), ['config', 'tasks']);
    assert.ok(plan.warnings.some((w) => /security keys/.test(w)));
    assert.ok(plan.warnings.some((w) => /unknown statuses/.test(w)));
    assert.equal(read(t.dir, '.bootstrap/config.json'), cfgBefore, 'preview is read-only');
    const rt = makeRuntime(t.dir, bareEnv(t.dir));
    assert.ok(rt.configWarnings.some((w) => /version 2.0/.test(w)));
    assert.throws(() => applyMigration(rt, plan), (e) => e.code === 'UNAUTHORIZED');
    rt.approvals.request({ action: 'migration.apply', target: `workspace:${t.dir}` }); grantAll(rt);
    const res = applyMigration(rt, plan);
    assert.equal(res.status, 'COMPLETED', JSON.stringify(res.validation));
    const cfg = JSON.parse(read(t.dir, '.bootstrap/config.json'));
    assert.equal(cfg.configVersion, '1', 'the current format'); assert.equal(cfg.mode, 'STARTUP_MODE'); assert.equal(cfg.resources.maxConcurrency, 3);
    assert.deepEqual(cfg.legacy, { customFlag: true, security: { preAuthorized: ['git.push'] } });
    const rt2 = makeRuntime(t.dir, bareEnv(t.dir));
    assert.deepEqual(rt2.config.security.preAuthorized, [], 'legacy security not honored');
    const tasks = rt2.tasks.list();
    assert.equal(tasks.length, 3);
    const done = tasks.find((x) => x.title === 'Write brief');
    assert.equal(done.status, 'COMPLETED'); assert.equal(done.validation.status, 'UNKNOWN'); assert.match(done.validation.humanException.reason, /not re-validated/);
    assert.ok(existsSync(res.reportFile));
    assert.ok(existsSync(join(t.dir, '.bootstrap/tasks.json')), 'legacy file preserved');
    // The rollback approval is bound to the backup id (audit A47-05).
    rt2.approvals.request({ action: 'migration.apply', target: `workspace:${t.dir}:rollback:${res.backupId}` }); grantAll(rt2);
    rollbackMigration(rt2, res.backupId);
    assert.equal(read(t.dir, '.bootstrap/config.json'), cfgBefore);
    assert.equal(makeRuntime(t.dir, bareEnv(t.dir)).tasks.list().length, 0);
  } finally { t.cleanup(); }
});

test('migration: markdown orchestrator layout and up-to-date installs', () => {
  const t = tempDir(); const u = tempDir();
  try {
    writeTree(t.dir, { 'docs/ORCHESTRATOR.md': '# Orchestrator', 'CLAUDE.md': 'Use the orchestrator', '.claude/agents/dev.md': 'x' });
    const p = planMigration(t.dir);
    assert.equal(p.layout, 'B');
    assert.ok(p.steps.some((x) => x.kind === 'init'));
    // Up to date: the current format, under its name "1" or its former name "2.1".
    writeTree(u.dir, { '.bootstrap/config.json': { configVersion: '2.1' } });
    assert.equal(planMigration(u.dir).steps.length, 0);
    assert.equal(planMigration(u.dir).detectedVersion, '1');
    writeTree(u.dir, { '.bootstrap/config.json': { configVersion: '1' } });
    assert.equal(planMigration(u.dir).steps.length, 0);
    assert.equal(planMigration(u.dir).detectedVersion, '1');
  } finally { t.cleanup(); u.cleanup(); }
});
