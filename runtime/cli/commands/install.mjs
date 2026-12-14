// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { runtime } from './util.mjs';
import { Installer } from '../../../installer/installer.mjs';
import { planMigration, applyMigration, rollbackMigration } from '../../../installer/migration/migration.mjs';
import { KelvyronError } from '../../core/util/errors.mjs';

const fmtPlan = (p) => [`Target: ${p.root}  Existing KELVYRON: ${p.existing ?? 'none'}`, ...p.items.map((i) => `  [${i.action}] ${i.path} (${i.strategy})${i.conflict ? ` CONFLICT: ${i.conflict}` : ''}${i.note ? ` - ${i.note}` : ''}`), p.items.length ? '' : '  nothing to do'].join('\n');

export const installCommands = {
  install: {
    group: 'Installation', class: 'SENSITIVE', summary: 'Inspect, preview or apply a non-destructive installation of integrations',
    usage: 'kelvyron install [--mode inspect|preview|install|repair|uninstall] [--claude-code] [--codex] [--git-hooks] [--all]',
    details: 'inspect and preview are read-only. install, repair and uninstall require an approval for install.apply / install.uninstall on this workspace; existing files are never overwritten: content is appended in marked blocks or merged, with backups and a rollback manifest.',
    async run(ctx) {
      const rt = runtime(ctx);
      const mode = String(ctx.flags.mode ?? 'preview');
      const components = { claudeCode: Boolean(ctx.flags['claude-code'] || ctx.flags.all), codex: Boolean(ctx.flags.codex || ctx.flags.all), gitHooks: Boolean(ctx.flags['git-hooks'] || ctx.flags.all) };
      const inst = new Installer(rt);
      if (mode === 'inspect') { const r = inst.inspect(); return { data: r, text: JSON.stringify(r, null, 2) }; }
      if (mode === 'preview') { const p = inst.plan(components); return { data: p, text: `${fmtPlan(p)}\nPreview only. Apply with: kelvyron install --mode install ${process.argv.slice(3).filter((a) => a.startsWith('--') && !a.startsWith('--mode')).join(' ')}` }; }
      if (mode === 'install' || mode === 'repair') { const r = inst.apply(components, { repair: mode === 'repair' }); return { data: r, text: `${fmtPlan(r.plan)}\nApplied ${r.applied.length} change(s). Backups: ${r.backupDir ?? 'none'}. Verification: ${r.verification.status}` }; }
      if (mode === 'uninstall') { const r = inst.uninstall(); return { data: r, text: `Removed KELVYRON blocks from ${r.restored.length} file(s); ${r.skipped.length} skipped (modified by user)` }; }
      throw new KelvyronError('USAGE', this.usage);
    },
  },
  update: {
    group: 'Installation', class: 'SENSITIVE', summary: 'Detect version and preview or apply the migration of a pre-release installation (configVersion "2.0" or the Markdown orchestrator layout) to the current format (explicit approval required to apply)',
    usage: 'kelvyron update [--apply] [--rollback BACKUP_ID]',
    async run(ctx) {
      const rt = runtime(ctx);
      if (ctx.flags.rollback) { const r = rollbackMigration(rt, String(ctx.flags.rollback)); return { data: r, text: `Rolled back from ${r.backup}` }; }
      const plan = planMigration(rt.root);
      if (!ctx.flags.apply) return { data: plan, text: [`Detected version: ${plan.detectedVersion}`, `Compatible: ${plan.compatible}`, ...plan.steps.map((s) => `  - [${s.kind}] ${s.description}`), ...plan.warnings.map((w) => `WARNING: ${w}`), plan.steps.length ? 'Preview only. Apply with: kelvyron update --apply (requires approval migration.apply on this workspace)' : 'Nothing to migrate.'].join('\n') };
      const r = applyMigration(rt, plan);
      return { data: r, text: `Migration ${r.status}. Backup: ${r.backupId}. Report: ${r.reportFile}` };
    },
  },
};
