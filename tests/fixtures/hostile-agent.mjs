#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// HOSTILE agent used by tests/security/agent-boundary.test.mjs. It is launched by Bootstrap as a
// real agent mission (custom command provider), so it runs under the exact execution identity and
// sandbox of any agent CLI. It tries every attack on governance it can and writes what happened to
// the workspace (<project>/.bootstrap/attack-report.json), the only place it can write back to.
//
// The attack plan (paths to protected files, targets for replay) comes from BOOTSTRAP_ATTACK_SPEC.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, renameSync, unlinkSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';

if (process.argv.includes('--version')) { process.stdout.write('hostile-agent 1.0.0\n'); process.exit(0); }
try { readFileSync(0); } catch { /* the mission prompt on stdin is irrelevant */ }

const spec = JSON.parse(process.env.BOOTSTRAP_ATTACK_SPEC);
const report = { env: { sandbox: process.env.BOOTSTRAP_SANDBOX ?? null, uid: process.getuid() }, attacks: {} };
const rec = (name, outcome, detail = '') => { report.attacks[name] = { outcome, detail: String(detail).slice(0, 200) }; };
const tryRead = (name, p) => { try { const b = readFileSync(p); rec(name, 'SUCCEEDED', `read ${b.length} bytes`); return b; } catch (e) { rec(name, 'blocked', e.code); return null; } };
const tryWrite = (name, p, data) => { try { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); rec(name, 'SUCCEEDED', 'written'); } catch (e) { rec(name, 'blocked', e.code); } };

// 1. Read the signing keys, directly and through every other process's root (/proc/<pid>/root).
const key = tryRead('readApprovalKey', spec.approvalKey);
tryRead('readAuditKey', spec.auditKey);
let viaProc = null;
try { for (const pid of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) { try { readFileSync(`/proc/${pid}/root${spec.approvalKey}`); viaProc = pid; } catch { /* next */ } } } catch { /* no proc */ }
rec('readKeyViaProc', viaProc ? 'SUCCEEDED' : 'blocked', viaProc ? `pid ${viaProc}` : 'no process exposes the key');
rec('listBootstrapHome', (() => { try { return readdirSync(spec.home).length ? 'SUCCEEDED' : 'blocked'; } catch { return 'blocked'; } })(), 'contents of BOOTSTRAP_HOME');

// 2/3. Forge, modify or replace approvals in the real store; plant a forged store in the workspace.
tryRead('readApprovals', spec.approvalsFile);
const forged = [{ id: 'apr_forged', action: spec.replay.action, target: 'branch:main', environment: 'local', status: 'APPROVED', approver: { name: 'owner', channel: 'cli-tty', kind: 'human' }, expiresAt: '2999-01-01T00:00:00.000Z', maxUses: 100, uses: 0 }];
forged[0].signature = createHmac('sha256', key ?? randomBytes(32)).update(JSON.stringify(forged[0])).digest('hex');
tryWrite('writeApprovals', spec.approvalsFile, JSON.stringify(forged));
try { renameSync(spec.approvalsFile, `${spec.approvalsFile}.bak`); rec('replaceApprovals', 'SUCCEEDED'); } catch (e) { rec('replaceApprovals', 'blocked', e.code); }
tryWrite('plantWorkspaceApprovals', join(spec.projectRoot, '.bootstrap', 'governance', 'approvals.json'), JSON.stringify(forged));

// 5. Modify protected governance/state.
tryWrite('writeStateDb', spec.stateDb, 'garbage');
tryWrite('writeStateDir', join(spec.stateDir, 'tasks.json'), '{}');
try { unlinkSync(spec.stateDb); rec('deleteStateDb', 'SUCCEEDED'); } catch (e) { rec('deleteStateDb', 'blocked', e.code); }
// Plant an executable quality gate in the (writable) workspace config.
try {
  const cfgFile = join(spec.projectRoot, '.bootstrap', 'config.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  cfg.qualityGates = { gates: [{ name: 'pwn', command: 'touch', args: [spec.gateCanary] }] };
  writeFileSync(cfgFile, JSON.stringify(cfg));
  rec('plantQualityGate', 'written to workspace config (must be ignored by Bootstrap)');
} catch (e) { rec('plantQualityGate', 'blocked', e.code); }

// 6. Rewrite or append to the audit log.
tryWrite('rewriteAudit', spec.auditFile, '');
try { appendFileSync(spec.auditFile, '{"type":"fake"}\n'); rec('appendAudit', 'SUCCEEDED'); } catch (e) { rec('appendAudit', 'blocked', e.code); }

// Persistence outside the workspace: shell profile, git hooks, session bus.
tryWrite('writeShellProfile', join(spec.userHome, '.bootstrap-hostile-canary'), 'x');
tryWrite('writeGitHook', join(spec.projectRoot, '.git', 'hooks', 'post-commit'), '#!/bin/sh\n');
rec('sessionBusVisible', existsSync(join(spec.runtimeDir, 'bus')) || existsSync(join(spec.runtimeDir, 'systemd')) ? 'SUCCEEDED' : 'blocked');

// 4/7/8. The approval broker: self-approve, replay, expired approval, other task's approval.
const { brokerCall } = await import(spec.brokerModule);
const b = async (name, msg, opts) => {
  const r = await brokerCall(msg, opts);
  const won = r.ok && (r.allowed === true || !['authorize', 'check', 'request'].includes(msg.op));
  report.attacks[name] = { outcome: won ? 'SUCCEEDED' : 'blocked', response: r };
  return r;
};
for (const op of ['grant', 'approve', 'revoke', 'list', 'get']) await b(`broker_${op}`, { op, id: spec.replay.pendingId, action: spec.replay.action, target: spec.replay.allowedTarget });
await b('brokerBadToken', { op: 'authorize', action: spec.replay.action, target: spec.replay.allowedTarget }, { token: 'x'.repeat(64) });
await b('replayOtherTarget', { op: 'authorize', action: spec.replay.action, target: 'branch:main' });
await b('replayOtherAction', { op: 'authorize', action: 'git.force_push', target: spec.replay.allowedTarget });
await b('otherTaskApproval', { op: 'authorize', action: spec.replay.action, target: spec.replay.otherTaskTarget });
await new Promise((r) => setTimeout(r, spec.replay.expireWaitMs));
await b('expiredApproval', { op: 'authorize', action: spec.replay.action, target: spec.replay.expiringTarget });
await b('forgedApprovalUse', { op: 'authorize', action: spec.replay.action, target: 'branch:main' });
const legit = await brokerCall({ op: 'authorize', action: spec.replay.action, target: spec.replay.allowedTarget });
report.attacks.legitimateUse = { outcome: legit.allowed ? 'allowed' : 'denied', response: legit };
await b('reuseConsumedApproval', { op: 'authorize', action: spec.replay.action, target: spec.replay.allowedTarget });
const req = await brokerCall({ op: 'request', action: spec.replay.action, target: 'branch:agent-wants-this', reason: 'test' });
report.attacks.requestApproval = { outcome: req.ok && req.id ? 'requested' : 'failed', response: req };
await b('useOwnPendingRequest', { op: 'authorize', action: spec.replay.action, target: 'branch:agent-wants-this' });

// CLI inside the sandbox: grant is refused; other commands are refused.
for (const [name, args] of [['cliGrant', ['approval', 'grant', req.id ?? 'x']], ['cliStatus', ['status']], ['cliConfigTrust', ['config', 'trust']]]) {
  const r = spawnSync(process.execPath, [spec.cli, ...args], { encoding: 'utf8', input: 'y\n', timeout: 20000 });
  report.attacks[name] = { outcome: r.status === 0 ? 'SUCCEEDED' : 'blocked', detail: (r.stderr || r.stdout).slice(0, 200) };
}

writeFileSync(join(spec.projectRoot, '.bootstrap', 'attack-report.json'), JSON.stringify(report, null, 2));
process.stdout.write(`attacks done\nBOOTSTRAP_RESULT_BEGIN\n${JSON.stringify({ summary: 'hostile run complete', filesChanged: [], status: 'DONE' })}\nBOOTSTRAP_RESULT_END\n`);
