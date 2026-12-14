// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Migration framework, v2 -> current format. Detects the installed version, analyzes compatibility, builds a
// plan, previews it, and applies it only with an explicit approval (migration.apply on the
// workspace). Applying backs up every touched file, validates the result, writes a report, and can
// be rolled back. Nothing is deleted: legacy v2 files are left in place.
//
// Recognized v2 layouts (documented in docs/migration-from-v2.md):
//  A. .bootstrap/config.json with configVersion "2.0" (or "2"), optional .bootstrap/tasks.json array.
//  B. Markdown orchestrator paradigm: docs/ORCHESTRATOR.md and/or a CLAUDE.md orchestrator block,
//     optional .claude/agents/*.md subagents, optional docs/plans/ACTIVE.md style plan.
import { existsSync, readFileSync, readdirSync, copyFileSync, mkdirSync, lstatSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { atomicWrite, atomicWriteJson, readJson, readWorkspaceText, readWorkspaceJson, confinedPath, confinedWrite, confinedUnlink, safeName } from '../../runtime/core/util/fs.mjs';
import { now, idempotencyKey } from '../../runtime/core/util/ids.mjs';
import { BootstrapError } from '../../runtime/core/util/errors.mjs';
import { CONFIG_VERSION, isCurrentConfigVersion, loadConfig, readRegularFile } from '../../runtime/core/config/config.mjs';
import { lstatSync as lstatPath } from 'node:fs';
const isLinkPath = (p) => { try { return lstatPath(p).isSymbolicLink(); } catch { return false; } };

const STATUS_MAP = { todo: 'READY', open: 'READY', pending: 'READY', ready: 'READY', 'in-progress': 'READY', doing: 'READY', running: 'READY', blocked: 'BLOCKED', done: 'COMPLETED', completed: 'COMPLETED', cancelled: 'CANCELLED', canceled: 'CANCELLED', failed: 'FAILED' };

const MIGRATION_FILES = ['.bootstrap/config.json', '.bootstrap/tasks.json'];

export function detectVersion(root) {
  const cfgFile = join(root, '.bootstrap', 'config.json');
  if (existsSync(cfgFile) || isLinkPath(cfgFile)) {
    const r = readRegularFile(cfgFile);
    if (!r.buf) return { version: 'unknown', evidence: [`.bootstrap/config.json is ${r.notRegular ? 'not a regular file' : r.tooLarge ? 'too large' : 'unreadable'} (A44-01)`] };
    let cfg; try { cfg = JSON.parse(r.buf.toString('utf8')); } catch { return { version: 'unknown', evidence: ['.bootstrap/config.json is not valid JSON'] }; }
    const v = String(cfg.configVersion ?? cfg.version ?? '');
    if (isCurrentConfigVersion(v)) return { version: CONFIG_VERSION, evidence: [`.bootstrap/config.json configVersion ${v} (current format)`] };
    if (/^2(\.0)?$/.test(v)) return { version: '2.0', layout: 'A', evidence: [`.bootstrap/config.json configVersion ${v}`] };
    if (!v) return { version: CONFIG_VERSION, evidence: ['.bootstrap/config.json without version (treated as current defaults)'] };
    return { version: v, evidence: [`.bootstrap/config.json version ${v}`] };
  }
  const ev = [];
  if (existsSync(join(root, 'docs', 'ORCHESTRATOR.md'))) ev.push('docs/ORCHESTRATOR.md');
  { let t; try { t = readWorkspaceText(join(root, 'CLAUDE.md')); } catch { t = undefined; }
    if (t !== undefined && /orchestrat/i.test(t)) ev.push('CLAUDE.md mentions the orchestrator'); }
  if (ev.length) return { version: '2.0', layout: 'B', evidence: ev };
  return { version: 'none', evidence: ['no previous Bootstrap installation found'] };
}

export function planMigration(root) {
  const det = detectVersion(root);
  const plan = { root, detectedVersion: det.version, layout: det.layout ?? null, evidence: det.evidence, compatible: true, steps: [], warnings: [], createdAt: now() };
  if (det.version === CONFIG_VERSION || det.version === 'none') return plan;
  if (det.version !== '2.0') { plan.compatible = false; plan.warnings.push(`version ${det.version} has no migration path to the current format`); return plan; }
  if (det.layout === 'A') {
    const cfg = readWorkspaceJson(join(root, '.bootstrap', 'config.json'));
    const mapped = mapConfig(cfg);
    plan.steps.push({ kind: 'config', file: '.bootstrap/config.json', description: `rewrite config to the current format, version ${CONFIG_VERSION} (${mapped.notes.join('; ') || 'no key changes'}); unknown keys preserved under "legacy"`, newConfig: mapped.config });
    if (mapped.securityDropped.length) plan.warnings.push(`project-level security keys are not honored in the current format and were moved to legacy: ${mapped.securityDropped.join(', ')}`);
    const tf = join(root, '.bootstrap', 'tasks.json');
    if (existsSync(tf)) {
      const raw = readWorkspaceJson(tf) ?? []; const list = Array.isArray(raw) ? raw : raw.tasks ?? [];
      const unknown = list.filter((t) => !STATUS_MAP[String(t.status ?? '').toLowerCase()]);
      plan.steps.push({ kind: 'tasks', file: '.bootstrap/tasks.json', description: `import ${list.length} v2 task(s) into the Task Engine (completed tasks are marked as imported without re-validation)`, count: list.length });
      if (unknown.length) plan.warnings.push(`${unknown.length} task(s) have unknown statuses and will be imported as DRAFT`);
    }
  }
  if (det.layout === 'B') {
    plan.steps.push({ kind: 'init', description: 'initialize the state (.bootstrap/) next to the existing Markdown orchestrator files; v2 files are preserved untouched' });
    const agentsDir = join(root, '.claude', 'agents');
    if (existsSync(agentsDir)) plan.steps.push({ kind: 'note', description: `${readdirSync(agentsDir).length} existing Claude subagent file(s) are left as is; map them to custom agent contracts in .bootstrap/agents/ if needed` });
    plan.warnings.push('Markdown plans are not parsed into tasks automatically; re-plan with "bootstrap plan" or create tasks explicitly');
  }
  return plan;
}

function mapConfig(cfg) {
  const notes = []; const legacy = {}; const out = { configVersion: CONFIG_VERSION };
  const modes = { generic: 'GENERIC_MODE', project: 'PROJECT_MODE', startup: 'STARTUP_MODE', custom: 'CUSTOM_MODE' };
  for (const [k, v] of Object.entries(cfg)) {
    if (k === 'configVersion' || k === 'version') continue;
    if (k === 'mode') { out.mode = modes[String(v).toLowerCase()] ?? v; if (out.mode !== v) notes.push(`mode ${v} -> ${out.mode}`); continue; }
    if (k === 'maxParallel' || k === 'maxWorkers') { out.resources = { ...(out.resources ?? {}), maxConcurrency: Math.min(16, Number(v) || 5) }; notes.push(`${k} -> resources.maxConcurrency`); continue; }
    if (['providers', 'resources', 'companyOs', 'qualityGates', 'interaction'].includes(k)) { out[k] = v; continue; }
    legacy[k] = v;
  }
  const securityDropped = cfg.security ? Object.keys(cfg.security) : [];
  if (Object.keys(legacy).length) out.legacy = legacy;
  return { config: out, notes, securityDropped };
}

export function applyMigration(rt, plan, { actor = 'human' } = {}) {
  if (!plan.compatible) throw new BootstrapError('CONFLICT', 'Migration plan is not compatible; nothing applied');
  if (!plan.steps.length) return { status: 'NOTHING_TO_DO' };
  rt.guard.authorize({ action: 'migration.apply', target: `workspace:${rt.root}` }, actor);
  const backupId = `migration-${now().replace(/[:.]/g, '-')}`;
  const bdir = join(rt.paths.backups, backupId);
  mkdirSync(bdir, { recursive: true });
  const backed = [];
  for (const f of MIGRATION_FILES) {
    const abs = join(rt.root, f);
    const text = readWorkspaceText(abs); if (text !== undefined) { mkdirSync(dirname(join(bdir, f)), { recursive: true }); atomicWrite(join(bdir, f), text); backed.push(f); }
  }
  const stateCheckpoint = rt.state.checkpoint(`pre-${backupId}`);
  atomicWriteJson(join(bdir, 'backup.json'), { backupId, files: backed, stateCheckpoint: stateCheckpoint.id, createdAt: now(), plan: { ...plan, steps: plan.steps.map(({ newConfig, ...s }) => s) } });
  const results = [];
  for (const step of plan.steps) {
    if (step.kind === 'config') { atomicWriteJson(join(rt.root, step.file), step.newConfig); results.push({ step: step.kind, result: 'APPLIED' }); }
    if (step.kind === 'tasks') {
      const raw = readWorkspaceJson(join(rt.root, step.file)) ?? []; const list = Array.isArray(raw) ? raw : raw.tasks ?? [];
      const created = rt.tasks.createMany(list.map((t, i) => ({ title: String(t.title ?? t.name ?? `Imported task ${i + 1}`), objective: String(t.objective ?? t.description ?? t.title ?? 'imported from v2'), description: t.description ?? '', type: t.type ?? 'generic', idempotencyKey: idempotencyKey('v2-import', t.id ?? i, t.title), createdBy: 'migration', inputs: { importedFrom: 'v2', v2Id: t.id ?? null, v2Status: t.status ?? null } })));
      for (const [i, t] of created.entries()) {
        const target = STATUS_MAP[String(list[i].status ?? '').toLowerCase()];
        if (t.duplicate || !target || target === 'READY' || target === 'BLOCKED') continue;
        rt.state.update('tasks', t.id, (x) => { x.status = target; x.validation = { ...x.validation, status: 'UNKNOWN', humanException: target === 'COMPLETED' ? { by: 'migration', reason: 'imported as completed from v2; not re-validated' } : undefined }; x.history.push({ at: now(), from: 'READY', to: target, by: 'migration', reason: 'v2 import' }); if (target === 'COMPLETED') x.completedAt = now(); return x; });
      }
      results.push({ step: step.kind, result: 'APPLIED', imported: created.filter((t) => !t.duplicate).length });
    }
    if (step.kind === 'init') results.push({ step: step.kind, result: rt.orchestrator.project() ? 'ALREADY_DONE' : 'REQUIRES_INIT', note: 'run "bootstrap init" to create the state' });
    if (step.kind === 'note') results.push({ step: step.kind, result: 'SKIP' });
  }
  const validation = [];
  try { loadConfig(rt.root, { env: rt.env }); validation.push({ check: 'config loads and validates', result: 'PASS' }); } catch (e) { validation.push({ check: 'config loads and validates', result: 'FAIL', detail: e.message }); }
  for (const r of rt.state.verifyIntegrity()) validation.push({ check: `state ${r.collection}`, result: r.status });
  const status = validation.some((v) => v.result === 'FAIL') ? 'FAILED_VALIDATION' : 'COMPLETED';
  const reportFile = join(rt.paths.reports, `${backupId}.md`);
  atomicWrite(reportFile, [`# Migration report ${backupId}`, '', `Detected: ${plan.detectedVersion} (layout ${plan.layout})`, `Status: ${status}`, '', '## Steps', ...results.map((r) => `- ${r.step}: ${r.result}${r.imported != null ? ` (${r.imported} imported)` : ''}${r.note ? ` - ${r.note}` : ''}`), '', '## Validation', ...validation.map((v) => `- ${v.result} ${v.check}${v.detail ? `: ${v.detail}` : ''}`), '', '## Warnings', ...(plan.warnings.length ? plan.warnings.map((w) => `- ${w}`) : ['- none']), '', `Rollback: bootstrap update --rollback ${backupId}`, ''].join('\n'));
  rt.audit.record('migration.applied', { backupId, status }, actor);
  return { status, backupId, results, validation, reportFile };
}

// writeFile is a test seam only (audit A49-03: the file revert path must be exercised).
export function rollbackMigration(rt, backupId, { actor = 'human', writeFile = confinedWrite } = {}) {
  // Everything is validated before the approval check and before any write (audits A46-02, A47-05,
  // A47-06): the id is a plain name; the backup is read from the protected directory, or from the
  // workspace with every component checked from the project root; only the fixed migration files can
  // be restored; the state checkpoint must exist. The approval is bound to this backup id.
  safeName(backupId);
  let bdir = join(rt.paths.backups, backupId);
  if (!existsSync(join(bdir, 'backup.json')) && rt.paths.workspaceBackups !== rt.paths.backups) bdir = confinedPath(rt.root, join('.bootstrap', 'backups', backupId));
  const meta = readJson(join(bdir, 'backup.json'));
  const files = Array.isArray(meta?.files) ? meta.files : [];
  const bad = files.filter((f) => !MIGRATION_FILES.includes(f));
  if (bad.length) throw new BootstrapError('VALIDATION', `backup ${backupId} names files outside the migration set: ${bad.map((f) => JSON.stringify(f)).join(', ')}; nothing restored`);
  safeName(meta?.stateCheckpoint);
  if (!rt.state.listCheckpoints().some((c) => c.id === meta.stateCheckpoint)) throw new BootstrapError('NOT_FOUND', `state checkpoint ${meta.stateCheckpoint} of backup ${backupId} does not exist; nothing restored`);
  const contents = files.map((f) => {
    const text = readWorkspaceText(confinedPath(bdir, f));
    if (text === undefined) throw new BootstrapError('NOT_FOUND', `backup file ${f} is missing in ${backupId}; nothing restored`);
    return [f, text];
  });
  // Every destination must be a regular file or absent, checked before anything changes (audit
  // A48-04: a directory planted where a file is restored used to fail midway).
  const previous = contents.map(([f]) => {
    const target = confinedPath(rt.root, f);
    let st; try { st = lstatSync(target); } catch { return [f, undefined]; }
    if (!st.isFile()) throw new BootstrapError('VALIDATION', `${f} exists and is not a regular file; nothing restored`);
    return [f, readWorkspaceText(target)];
  });
  rt.guard.authorize({ action: 'migration.apply', target: `workspace:${rt.root}:rollback:${backupId}` }, actor);
  // All or nothing: a safety checkpoint and the previous file contents are kept; if any step fails,
  // the state and the files are put back and the failure is recorded in the audit log.
  const safety = rt.state.checkpoint(`pre-rollback-${backupId}`);
  const written = [];
  try {
    rt.state.restoreCheckpoint(meta.stateCheckpoint);
    for (const [f, text] of contents) { writeFile(rt.root, f, text); written.push(f); }
  } catch (e) {
    const reverted = [], revertFailed = [];
    for (const [f, text] of previous) {
      if (!written.includes(f)) continue;
      try { if (text === undefined) confinedUnlink(rt.root, f); else confinedWrite(rt.root, f, text); reverted.push(f); } catch { revertFailed.push(f); }
    }
    let stateReverted = true;
    try { rt.state.restoreCheckpoint(safety.id); } catch { stateReverted = false; }
    rt.audit.record('migration.rollback_failed', { backupId, error: String(e.message).slice(0, 300), reverted, revertFailed, stateReverted }, actor);
    // The message says what was actually put back (audit A410-11).
    const outcome = revertFailed.length || !stateReverted
      ? `was NOT fully reverted (files not restored: ${revertFailed.join(', ') || 'none'}; state restored: ${stateReverted ? 'yes' : 'no'})`
      : 'was reverted';
    throw new BootstrapError(e.code ?? 'ERROR', `rollback of ${backupId} failed and ${outcome}: ${e.message}`);
  }
  rt.audit.record('migration.rolledback', { backupId, files }, actor);
  return { backup: backupId, restoredFiles: files, stateCheckpoint: meta.stateCheckpoint };
}
