// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Web UI authentication management (cycle 2.15, docs/security.md "Web authentication and decisions").
// Enrollment codes, passkey listing and revocation, the TOTP fallback and session revocation are
// managed here, in the human's own terminal; the web UI cannot add a second passkey or revoke one.
import { KelvyronError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { runtime, requireArg, intFlag, table, humanApprover, agentContext } from './util.mjs';
import { createEnrollmentCode, readWebStore, mutateWebStore, mutateSealed, publicCredential, bumpSessionEpoch, enrollmentOpen, storeIntegrity, sealStore, WEB_LIMITS } from '../../security/web-credentials.mjs';
import { newTotpSecret, otpauthUri } from '../../security/totp.mjs';

function humanTerminal(ctx, what) {
  const inAgent = agentContext(ctx.env);
  if (inAgent) throw new KelvyronError('UNAUTHORIZED', `${what} cannot be done from inside an agent session (${inAgent} is set). Run it yourself in a separate terminal.`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new KelvyronError('UNAUTHORIZED', `${what} requires an interactive terminal. Piped or scripted use is refused.`);
}
const listCredentials = (rt, env) => (rt.approvals.remote ? rt.approvals.remote.webauthnCredentials() : readWebStore(env).credentials.map(publicCredential));

export const webCommands = {
  'web enroll': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'Print a one-time code to enroll a passkey for the web UI (human, interactive terminal only)',
    usage: 'kelvyron web enroll [--ttl MINUTES]',
    details: `The code (100 bits, single use, ${WEB_LIMITS.enrollTtlMin} minutes by default, at most ${WEB_LIMITS.enrollMaxTtlMin}, burned after ${WEB_LIMITS.enrollMaxAttempts} wrong tries) is typed on the web sign-in page together with the approver passphrase, then the browser creates the passkey (user verification required). A new code replaces any previous one.`,
    async run(ctx) {
      humanTerminal(ctx, 'Opening passkey enrollment');
      const ttl = ctx.flags.ttl === undefined ? WEB_LIMITS.enrollTtlMin : intFlag(ctx.flags.ttl, 'ttl', { min: 1, max: WEB_LIMITS.enrollMaxTtlMin });
      const rt = runtime(ctx);
      const n = listCredentials(rt, ctx.env).length;
      if (n >= WEB_LIMITS.maxCredentials) throw new KelvyronError('CONFLICT', `At most ${WEB_LIMITS.maxCredentials} passkeys; revoke one first (kelvyron web credentials revoke ID)`);
      const { code, expiresAt } = createEnrollmentCode(ctx.env, { ttlMinutes: ttl });
      rt.audit.record('web.enrollment.opened', { expiresAt, existingCredentials: n }, 'human');
      // The code is shown on the terminal only; it is not part of the JSON data (never logged).
      process.stdout.write(`Enrollment code (single use, expires ${expiresAt}):\n\n    ${code}\n\nOpen the web UI sign-in page, choose "Enroll a passkey", type this code and your approver passphrase.\n`);
      return { data: { expiresAt, existingCredentials: n }, text: 'Enrollment is open.' };
    },
  },
  'web status': {
    group: 'Web UI', class: 'READ_ONLY', summary: 'Show the web UI authentication state (passkeys, enrollment, TOTP, mode)', usage: 'kelvyron web status',
    async run(ctx) {
      const rt = runtime(ctx);
      const store = readWebStore(ctx.env);
      let creds = []; let error = null;
      try { creds = listCredentials(rt, ctx.env); } catch (e) { error = e.message; }
      const data = {
        mode: rt.approvals.remote ? 'daemon' : 'in-process', enrolledCount: creds.length, enrollmentOpen: enrollmentOpen(ctx.env), totp: Boolean(store.totp?.secret),
        decisions: rt.config.security.web?.decisions !== false && (Boolean(rt.approvals.remote) || rt.config.security.web?.allowInProcessDecisions === true),
        approverDaemonRequired: !rt.approvals.remote && rt.config.security.web?.allowInProcessDecisions !== true,
        storeSeal: rt.approvals.remote ? 'daemon' : storeIntegrity(store), sessionEpoch: store.sessionEpoch ?? 0, ...(error ? { error } : {}),
      };
      return { data, text: [
        `Passkeys: ${data.enrolledCount} (verified ${data.mode === 'daemon' ? 'by the approval daemon' : 'in the serve process'})`,
        `Enrollment code active: ${data.enrollmentOpen ? 'yes' : 'no'}`, `TOTP fallback: ${data.totp ? 'enabled' : 'disabled'}`,
        `Web approval decisions: ${data.decisions ? 'enabled (passkey step-up per decision)' : data.approverDaemonRequired ? 'read-only (needs the separate approver identity, or security.web.allowInProcessDecisions)' : 'disabled (security.web.decisions is false)'}`,
        ...(data.mode === 'in-process' ? [`Passkey store seal: ${data.storeSeal}${['UNSEALED', 'TAMPERED'].includes(data.storeSeal) ? ' (review "kelvyron web credentials list", then "kelvyron web credentials seal")' : ''}`] : []),
        ...(error ? [`WARNING: ${terminalText(error)}`] : []),
      ].join('\n') };
    },
  },
  'web credentials': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'List passkeys, revoke one, or seal the passkey store (revoke and seal: human, interactive terminal, approver passphrase)',
    usage: 'kelvyron web credentials list | kelvyron web credentials revoke CREDENTIAL_ID | kelvyron web credentials seal',
    details: 'Revoking a passkey also ends every web session. In daemon mode the approval daemon holds the passkeys and checks the passphrase itself. In-process mode: the passkey store is sealed with a key derived from the approver passphrase; "seal" re-seals it after you reviewed the listed passkeys (a store created by an older version, or one that fails its seal check).',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'list or revoke', this.usage);
      const rt = runtime(ctx);
      if (sub === 'list') {
        const rows = listCredentials(rt, ctx.env);
        return { data: rows, text: table(rows.map((c) => ({ ...c, id: `${c.id.slice(0, 22)}${c.id.length > 22 ? '...' : ''}`, label: terminalText(c.label) })), [['id', 'ID'], ['label', 'LABEL'], ['alg', 'ALG'], ['createdAt', 'CREATED'], ['lastUsedAt', 'LAST USED']]) };
      }
      if (sub === 'seal') {
        if (rt.approvals.remote) throw new KelvyronError('USAGE', 'In daemon mode the approval daemon holds the passkeys; there is no local store to seal.');
        humanTerminal(ctx, 'Sealing the passkey store');
        const store = readWebStore(ctx.env);
        const rows = store.credentials.map(publicCredential);
        process.stdout.write(`Passkeys that will be trusted (check that you enrolled every one of them; revoke the others first):\n${table(rows.map((c) => ({ ...c, label: terminalText(c.label) })), [['id', 'ID'], ['label', 'LABEL'], ['createdAt', 'CREATED'], ['lastUsedAt', 'LAST USED']])}\nTOTP fallback: ${store.totp?.secret ? 'enabled (its secret is sealed too)' : 'disabled'}\nCurrent seal: ${storeIntegrity(store)}\n`);
        const approver = await humanApprover(ctx, 'seal', `Seal ${rows.length} passkey(s) with your approver passphrase`);
        mutateWebStore(ctx.env, (s) => { sealStore(s, approver.passphrase, { newSalt: true }); });
        bumpSessionEpoch(ctx.env);
        rt.audit.record('web.store.sealed', { credentials: rows.length, totp: Boolean(store.totp?.secret) }, 'human');
        return { data: { sealed: rows.length }, text: `Passkey store sealed (${rows.length} passkey(s)); every web session ended.` };
      }
      if (sub !== 'revoke') throw new KelvyronError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      const prefix = requireArg(ctx.args[1], 'CREDENTIAL_ID', this.usage);
      humanTerminal(ctx, 'Revoking a passkey');
      const matches = listCredentials(rt, ctx.env).filter((c) => c.id === prefix || (prefix.length >= 8 && c.id.startsWith(prefix.replace(/\.\.\.$/, ''))));
      if (matches.length !== 1) throw new KelvyronError(matches.length ? 'USAGE' : 'NOT_FOUND', matches.length ? 'That prefix matches several passkeys; give more characters' : 'No such passkey (kelvyron web credentials list)');
      const id = matches[0].id;
      const approver = await humanApprover(ctx, id.slice(-6), `Revoke web passkey "${matches[0].label}" (${id.slice(0, 16)}...)`);
      if (rt.approvals.remote) rt.approvals.remote.webauthnRevokeCredential(id, approver.passphrase);
      let sealState = 'daemon';
      // Removing a passkey never needs a valid seal; the store is re-sealed only when its seal was valid.
      if (!rt.approvals.remote) sealState = mutateSealed(ctx.env, approver.passphrase, (s) => { s.credentials = s.credentials.filter((c) => c.id !== id); }, { allowBroken: true }).state;
      bumpSessionEpoch(ctx.env);
      rt.audit.record('web.credential.revoked', { keyRef: id.slice(0, 16), label: matches[0].label }, 'human');
      const warn = ['TAMPERED', 'UNSEALED'].includes(sealState) ? ` WARNING: the passkey store seal is ${sealState}; review "kelvyron web credentials list", then run "kelvyron web credentials seal".` : '';
      return { data: { revoked: id, seal: sealState }, text: `Passkey revoked; every web session ended.${warn}` };
    },
  },
  'web totp': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'Enable or disable the TOTP sign-in fallback (human, interactive terminal, approver passphrase)',
    usage: 'kelvyron web totp enable | kelvyron web totp disable',
    details: 'Opt-in. TOTP sign-in also asks for the approver passphrase. A TOTP session can read and start or message missions, but approval decisions and provider changes still need a passkey confirmation (in the in-process approver mode a SENSITIVE decision within the decision window opened by a passkey needs no new prompt). The secret is shown once on this terminal and kept in KELVYRON_HOME/web (0600).',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'enable or disable', this.usage);
      if (!['enable', 'disable'].includes(sub)) throw new KelvyronError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      humanTerminal(ctx, 'Changing the TOTP fallback');
      const rt = runtime(ctx);
      const approver = await humanApprover(ctx, sub, sub === 'enable' ? 'Enable TOTP sign-in for the web UI' : 'Disable TOTP sign-in for the web UI');
      // In-process mode the TOTP secret is covered by the passkey store seal (re-sealed here). In
      // daemon mode the passphrase is the daemon's, the local store is not sealed.
      const change = (fn) => (rt.approvals.remote ? mutateWebStore(ctx.env, fn) : mutateSealed(ctx.env, approver.passphrase, fn, { allowBroken: sub === 'disable' }));
      if (sub === 'disable') {
        change((s) => { s.totp = null; });
        bumpSessionEpoch(ctx.env);
        rt.audit.record('web.totp.disabled', {}, 'human');
        return { data: { totp: false }, text: 'TOTP sign-in disabled; every web session ended.' };
      }
      const secret = newTotpSecret();
      change((s) => { s.totp = { secret, lastCounter: -1 }; });
      rt.audit.record('web.totp.enabled', {}, 'human');
      process.stdout.write(`Add this to your authenticator app (shown once):\n\n    ${otpauthUri(secret)}\n\n    secret: ${secret}\n\n`);
      return { data: { totp: true }, text: 'TOTP sign-in enabled.' };
    },
  },
  'web sessions': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'End every web UI session at once', usage: 'kelvyron web sessions revoke',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'revoke', this.usage);
      if (sub !== 'revoke') throw new KelvyronError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      const inAgent = agentContext(ctx.env);
      if (inAgent) throw new KelvyronError('UNAUTHORIZED', `Web sessions cannot be managed from inside an agent session (${inAgent} is set).`);
      const epoch = bumpSessionEpoch(ctx.env);
      runtime(ctx).audit.record('web.sessions.revoked', { epoch }, 'human');
      return { data: { epoch }, text: 'Every web session ended; sign in again in the browser.' };
    },
  },
};
