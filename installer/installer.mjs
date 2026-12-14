// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Universal non-destructive installer. Modes: INSPECT and PREVIEW (read-only), INSTALL, UPDATE
// (see migration/), REPAIR and UNINSTALL. Existing user files are never overwritten: KELVYRON
// appends marked blocks, merges JSON additively, or refuses and reports the conflict. Every applied
// change is backed up and recorded in the install manifest for rollback.
import { existsSync, readFileSync, readdirSync, mkdirSync, chmodSync, rmdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, readWorkspaceText, readWorkspaceJson, confinedPath, confinedWrite, confinedUnlink } from '../runtime/core/util/fs.mjs';
import { readRegularFile } from '../runtime/core/config/config.mjs';
import { sha256, now } from '../runtime/core/util/ids.mjs';
import { KelvyronError } from '../runtime/core/util/errors.mjs';
import { inspectTarget } from './conflict-detector.mjs';
import { backupFile } from './backup.mjs';
import { rollback } from './rollback.mjs';
import { BLOCK_BEGIN, BLOCK_END, findBlock, hasBlock, readManifest, loadManifest, writeManifest } from './manifest.mjs';

const KELVYRON_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tpl = (p) => readFileSync(join(KELVYRON_ROOT, p), 'utf8').replaceAll('{{KELVYRON_ROOT}}', KELVYRON_ROOT);
const SKILL_PATH = '.claude/skills/kelvyron/SKILL.md';
const LEGACY_SKILL_PATH = '.claude/skills/bootstrap-orchestrator/SKILL.md';
const HOOK_CMD = `node ${join(KELVYRON_ROOT, 'integrations/claude-code/hooks/pretooluse-guard.mjs')}`;

function block(kind, body) { return `${BLOCK_BEGIN(kind)}\n${body.trim()}\n${BLOCK_END(kind)}\n`; }
// A block under the former markers (before the rename) is replaced or removed the same way.
function replaceBlock(text, kind, body) {
  const at = findBlock(text, kind);
  if (!at) return `${text.replace(/\s*$/, '\n\n')}${block(kind, body)}`;
  return `${text.slice(0, at.start)}${block(kind, body).trimEnd()}${text.slice(at.end)}`;
}
function removeBlock(text, kind) {
  const at = findBlock(text, kind);
  if (!at) return text;
  return `${text.slice(0, at.start).replace(/\n+$/, '\n')}${text.slice(at.end).replace(/^\n+/, '')}`;
}

const CLAUDE_BLOCK = `## KELVYRON\n\nThis workspace is governed by KELVYRON. Use the \`kelvyron\` skill and the \`kelvyron\` CLI (\`bootstrap\` is the same command under its former name) for planning, task tracking, approvals and reports. Do not create a separate orchestration system. Protected operations require a human approval (see \`kelvyron approval list\`).`;

export class Installer {
  constructor(rt) { this.rt = rt; this.root = rt.root; }

  inspect() {
    const r = this.root;
    const has = (p) => existsSync(join(r, p));
    const wd = this.rt.paths.workspaceDir;
    const hooksDir = this.rt.git.isRepo() ? join(this.rt.git.topLevel(), '.git', 'hooks') : null;
    return {
      root: r, bootstrap: { initialized: has(`${wd}/state/project.json`) || has(`${wd}/state.db`), configVersion: has(`${wd}/config.json`) ? (() => { const f = readRegularFile(join(r, wd, 'config.json')); try { return f.buf ? JSON.parse(f.buf.toString('utf8'))?.configVersion ?? 'unknown' : 'unreadable'; } catch { return 'invalid'; } })() : null, manifest: loadManifest(this.rt.paths, { allowWorkspace: true }).manifest },
      instructions: ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules'].filter(has),
      claude: { settings: has('.claude/settings.json'), localSettings: has('.claude/settings.local.json'), skills: has('.claude/skills') ? readdirSync(join(r, '.claude/skills')) : [] },
      codex: { projectConfig: has('.codex/config.toml') },
      gitHooks: hooksDir && existsSync(hooksDir) ? readdirSync(hooksDir).filter((f) => !f.endsWith('.sample')) : [],
      workflows: has('.github/workflows') ? readdirSync(join(r, '.github/workflows')) : [],
    };
  }

  legacySkill() {
    const abs = join(this.root, LEGACY_SKILL_PATH);
    if (!existsSync(abs)) return null;
    let text; try { text = readWorkspaceText(abs); } catch { text = undefined; }
    const entry = loadManifest(this.rt.paths).manifest?.files.find((f) => f.path === LEGACY_SKILL_PATH);
    const ours = text !== undefined && entry && entry.sha256 === sha256(text);
    return ours
      ? { path: LEGACY_SKILL_PATH, strategy: 'remove-legacy', action: 'remove', owner: 'bootstrap', conflict: null, note: 'skill installed under its former name; replaced by the kelvyron skill (backed up first)', content: null }
      : { path: LEGACY_SKILL_PATH, strategy: 'remove-legacy', action: 'skip', owner: 'user', conflict: null, note: 'skill under the former name, changed or not installed by KELVYRON: left in place; remove it yourself once the kelvyron skill replaces it', content: null };
  }

  // Planned changes; every item says what would happen and whether it conflicts.
  plan({ claudeCode = false, codex = false, gitHooks = false } = {}) {
    const items = [];
    // Only the protected manifest decides that a file is ours (a workspace copy is repository-controlled).
    const installed = loadManifest(this.rt.paths).manifest?.files ?? [];
    const add = (path, strategy, content, note) => {
      const abs = join(this.root, path);
      const ins = inspectTarget(abs, strategy, content, { installedSha: installed.find((f) => f.path === path && f.strategy === strategy)?.sha256 ?? null });
      items.push({ path, strategy, action: ins.action, owner: ins.owner, conflict: ins.conflict, note, content });
    };
    if (claudeCode) {
      add(SKILL_PATH, 'create', tpl('integrations/claude-code/SKILL.md'), 'Claude Code skill');
      // The skill under its former name: removed (after a backup) only when this installer wrote it and
      // it is unchanged since; otherwise it is left in place and reported.
      const legacy = this.legacySkill();
      if (legacy) items.push(legacy);
      add('.claude/settings.json', 'merge-json', null, 'adds the KELVYRON PreToolUse guard hook; existing settings preserved');
      add('CLAUDE.md', 'append-block', block('md', CLAUDE_BLOCK), 'appends a marked KELVYRON section; existing content preserved');
    }
    if (codex) add('AGENTS.md', 'append-block', block('md', tpl('integrations/codex/AGENTS.md')), 'appends a marked KELVYRON section; existing content preserved');
    if (gitHooks) {
      if (!this.rt.git.isRepo()) items.push({ path: '.git/hooks', strategy: 'chain-hook', action: 'skip', conflict: 'not a git repository', note: 'git hooks' });
      else for (const h of ['pre-commit', 'commit-msg', 'pre-push']) add(relative(this.root, join(this.rt.git.topLevel(), '.git', 'hooks', h)), 'chain-hook', tpl(`hooks/${h}`), `git ${h} hook`);
    }
    for (const i of items) if (i.strategy === 'merge-json' && i.action !== 'skip') {
      const cur = readWorkspaceJson(join(this.root, i.path)) ?? {};
      const pre = cur.hooks?.PreToolUse ?? [];
      if (pre.some((m) => (m.hooks ?? []).some((h) => h.command === HOOK_CMD))) i.action = 'none';
      else i.action = existsSync(join(this.root, i.path)) ? 'merge-json' : 'create';
    }
    return { root: this.root, existing: loadManifest(this.rt.paths, { allowWorkspace: true }).manifest?.bootstrapVersion ?? null, items: items.map(({ content, ...x }) => x), _items: items };
  }

  apply(components, { repair = false, actor = 'installer' } = {}) {
    const action = 'install.apply';
    const target = `workspace:${this.root}`;
    this.rt.guard.authorize({ action, target }, actor);
    if (components.gitHooks) this.rt.guard.authorize({ action: 'git.hooks.install', target }, actor);
    const plan = this.plan(components);
    const stamp = now().replace(/[:.]/g, '-');
    const backupDir = join(this.rt.paths.backups, `install-${stamp}`);
    const manifest = loadManifest(this.rt.paths).manifest ?? { bootstrapVersion: this.rt.version, installedAt: now(), files: [] };
    const applied = [];
    for (const item of plan._items) {
      if (item.action === 'skip' || item.action === 'none') continue;
      const abs = join(this.root, item.path);
      const backup = backupFile(this.root, backupDir, abs, this.rt.paths.backups);
      if (item.strategy === 'remove-legacy') {
        // Not recorded for rollback: an uninstall must not bring the former skill back (its backup stays in backupDir).
        confinedUnlink(this.root, item.path);
        try { rmdirSync(dirname(abs)); } catch { /* not empty, or already gone */ }
        manifest.files = manifest.files.filter((f) => f.path !== item.path);
        applied.push(item.path);
        continue;
      }
      let content;
      if (item.strategy === 'create' || item.strategy === 'chain-hook') content = item.content;
      else if (item.strategy === 'append-block') content = readWorkspaceText(abs) !== undefined ? replaceBlock(readWorkspaceText(abs), 'md', item.content.split('\n').slice(1, -2).join('\n')) : item.content;
      else if (item.strategy === 'merge-json') {
        const cur = readWorkspaceJson(abs) ?? {};
        cur.hooks ??= {}; cur.hooks.PreToolUse ??= [];
        cur.hooks.PreToolUse.push({ matcher: 'Bash|Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: HOOK_CMD, timeout: 30 }] });
        content = `${JSON.stringify(cur, null, 2)}\n`;
      }
      mkdirSync(dirname(abs), { recursive: true });
      atomicWrite(abs, content);
      if (item.strategy === 'chain-hook') chmodSync(abs, 0o755);
      manifest.files = manifest.files.filter((f) => f.path !== item.path);
      manifest.files.push({ path: item.path, strategy: item.strategy, sha256: sha256(content), backup });
      applied.push(item.path);
    }
    const written = writeManifest(this.rt.paths.installManifest, { ...manifest, bootstrapVersion: this.rt.version });
    const verification = this.verify(written);
    this.rt.audit.record('install.applied', { applied, repair, verification: verification.status }, actor);
    return { plan: { ...plan, _items: undefined }, applied, backupDir: applied.length ? backupDir : null, verification };
  }

  verify(manifest = loadManifest(this.rt.paths).manifest) {
    if (!manifest) return { status: 'SKIP', problems: ['no installation manifest'] };
    const problems = [];
    for (const f of manifest.files) {
      let abs; try { abs = confinedPath(this.root, f.path); } catch (e) { problems.push(e.message); continue; }
      let text; try { text = readWorkspaceText(abs); } catch (e) { problems.push(e.message); continue; }
      if (text === undefined) { problems.push(`${f.path} missing`); continue; }
      if (f.strategy === 'merge-json') { try { if (!JSON.stringify(JSON.parse(text)).includes('pretooluse-guard.mjs')) problems.push(`${f.path} lacks the guard hook`); } catch { problems.push(`${f.path} invalid JSON`); } }
      if (f.strategy === 'append-block' && !hasBlock(text, 'md')) problems.push(`${f.path} lacks the KELVYRON block`);
    }
    return { status: problems.length ? 'FAIL' : 'PASS', problems };
  }

  uninstall({ actor = 'installer' } = {}) {
    this.rt.guard.authorize({ action: 'install.uninstall', target: `workspace:${this.root}` }, actor);
    const { manifest } = loadManifest(this.rt.paths);
    if (!manifest) throw new KelvyronError('NOT_FOUND', existsSync(this.rt.paths.workspaceInstallManifest) ? 'Only a workspace install manifest exists (written by an older version, or planted); it is not trusted for uninstall. Run install again to record a protected manifest, then uninstall.' : 'No KELVYRON installation manifest found');
    const restored = []; const skipped = [];
    const backupDir = join(this.rt.paths.backups, `uninstall-${now().replace(/[:.]/g, '-')}`);
    for (const f of manifest.files) {
      // Confined to the project root: a manifest entry can never reach a file outside it (A46-01).
      let abs; try { abs = confinedPath(this.root, f.path); } catch (e) { skipped.push({ path: f.path, reason: e.message }); continue; }
      let text; try { text = readWorkspaceText(abs); } catch (e) { skipped.push({ path: f.path, reason: e.message }); continue; }
      if (text === undefined) continue;
      backupFile(this.root, backupDir, abs, this.rt.paths.backups);
      if (f.strategy === 'append-block') { confinedWrite(this.root, f.path, removeBlock(text, 'md')); restored.push(f.path); }
      else if (f.strategy === 'merge-json') {
        let cur; try { cur = JSON.parse(text); } catch { skipped.push({ path: f.path, reason: 'invalid JSON' }); continue; }
        cur.hooks ??= {};
        cur.hooks.PreToolUse = (cur.hooks?.PreToolUse ?? []).filter((m) => !(m.hooks ?? []).some((h) => h.command === HOOK_CMD));
        if (!cur.hooks.PreToolUse.length) delete cur.hooks.PreToolUse;
        if (!Object.keys(cur.hooks).length) delete cur.hooks;
        confinedWrite(this.root, f.path, `${JSON.stringify(cur, null, 2)}\n`); restored.push(f.path);
      } else {
        const r = rollback(this.root, { files: [{ ...f, backup: null }] }, { backupsRoot: this.rt.paths.backups });
        restored.push(...r.restored); skipped.push(...r.skipped);
      }
    }
    writeManifest(this.rt.paths.installManifest, { ...manifest, files: manifest.files.filter((f) => skipped.some((s) => s.path === f.path)) });
    this.rt.audit.record('install.uninstalled', { restored, skipped }, actor);
    return { restored, skipped, backupDir };
  }

  // Its own approval (audits A47-03, A48-11): a rollback restores and deletes workspace files.
  rollback({ actor = 'installer' } = {}) {
    this.rt.guard.authorize({ action: 'install.rollback', target: `workspace:${this.root}` }, actor);
    const { manifest: m } = loadManifest(this.rt.paths);
    if (!m) throw new KelvyronError('NOT_FOUND', 'No protected install manifest');
    return rollback(this.root, m, { backupsRoot: this.rt.paths.backups });
  }
}
