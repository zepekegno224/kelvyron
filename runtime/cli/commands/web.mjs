// Web UI authentication management (cycle 2.15, docs/security.md "Web authentication and decisions").
// Enrollment codes, passkey listing and revocation, the TOTP fallback and session revocation are
// managed here, in the human's own terminal; the web UI cannot add a second passkey or revoke one.
import { BootstrapError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { runtime, requireArg, intFlag, table, humanApprover, agentContext } from './util.mjs';
import { createEnrollmentCode, readWebStore, mutateWebStore, publicCredential, bumpSessionEpoch, enrollmentOpen, WEB_LIMITS } from '../../security/web-credentials.mjs';
import { newTotpSecret, otpauthUri } from '../../security/totp.mjs';

function humanTerminal(ctx, what) {
  const inAgent = agentContext(ctx.env);
  if (inAgent) throw new BootstrapError('UNAUTHORIZED', `${what} cannot be done from inside an agent session (${inAgent} is set). Run it yourself in a separate terminal.`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new BootstrapError('UNAUTHORIZED', `${what} requires an interactive terminal. Piped or scripted use is refused.`);
}
const listCredentials = (rt, env) => (rt.approvals.remote ? rt.approvals.remote.webauthnCredentials() : readWebStore(env).credentials.map(publicCredential));

export const webCommands = {
  'web enroll': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'Print a one-time code to enroll a passkey for the web UI (human, interactive terminal only)',
    usage: 'bootstrap web enroll [--ttl MINUTES]',
    details: `The code (100 bits, single use, ${WEB_LIMITS.enrollTtlMin} minutes by default, at most ${WEB_LIMITS.enrollMaxTtlMin}, burned after ${WEB_LIMITS.enrollMaxAttempts} wrong tries) is typed on the web sign-in page together with the approver passphrase, then the browser creates the passkey (user verification required). A new code replaces any previous one.`,
    async run(ctx) {
      humanTerminal(ctx, 'Opening passkey enrollment');
      const ttl = ctx.flags.ttl === undefined ? WEB_LIMITS.enrollTtlMin : intFlag(ctx.flags.ttl, 'ttl', { min: 1, max: WEB_LIMITS.enrollMaxTtlMin });
      const rt = runtime(ctx);
      const n = listCredentials(rt, ctx.env).length;
      if (n >= WEB_LIMITS.maxCredentials) throw new BootstrapError('CONFLICT', `At most ${WEB_LIMITS.maxCredentials} passkeys; revoke one first (bootstrap web credentials revoke ID)`);
      const { code, expiresAt } = createEnrollmentCode(ctx.env, { ttlMinutes: ttl });
      rt.audit.record('web.enrollment.opened', { expiresAt, existingCredentials: n }, 'human');
      // The code is shown on the terminal only; it is not part of the JSON data (never logged).
      process.stdout.write(`Enrollment code (single use, expires ${expiresAt}):\n\n    ${code}\n\nOpen the web UI sign-in page, choose "Enroll a passkey", type this code and your approver passphrase.\n`);
      return { data: { expiresAt, existingCredentials: n }, text: 'Enrollment is open.' };
    },
  },
  'web status': {
    group: 'Web UI', class: 'READ_ONLY', summary: 'Show the web UI authentication state (passkeys, enrollment, TOTP, mode)', usage: 'bootstrap web status',
    async run(ctx) {
      const rt = runtime(ctx);
      const store = readWebStore(ctx.env);
      let creds = []; let error = null;
      try { creds = listCredentials(rt, ctx.env); } catch (e) { error = e.message; }
      const data = {
        mode: rt.approvals.remote ? 'daemon' : 'in-process', enrolledCount: creds.length, enrollmentOpen: enrollmentOpen(ctx.env), totp: Boolean(store.totp?.secret),
        decisions: rt.config.security.web?.decisions !== false, sessionEpoch: store.sessionEpoch ?? 0, ...(error ? { error } : {}),
      };
      return { data, text: [
        `Passkeys: ${data.enrolledCount} (verified ${data.mode === 'daemon' ? 'by the approval daemon' : 'in the serve process'})`,
        `Enrollment code active: ${data.enrollmentOpen ? 'yes' : 'no'}`, `TOTP fallback: ${data.totp ? 'enabled' : 'disabled'}`,
        `Web approval decisions: ${data.decisions ? 'enabled (passkey step-up per decision)' : 'disabled (security.web.decisions is false)'}`,
        ...(error ? [`WARNING: ${terminalText(error)}`] : []),
      ].join('\n') };
    },
  },
  'web credentials': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'List passkeys, or revoke one (revoke: human, interactive terminal, approver passphrase)',
    usage: 'bootstrap web credentials list | bootstrap web credentials revoke CREDENTIAL_ID',
    details: 'Revoking a passkey also ends every web session. In daemon mode the approval daemon holds the passkeys and checks the passphrase itself.',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'list or revoke', this.usage);
      const rt = runtime(ctx);
      if (sub === 'list') {
        const rows = listCredentials(rt, ctx.env);
        return { data: rows, text: table(rows.map((c) => ({ ...c, id: `${c.id.slice(0, 22)}${c.id.length > 22 ? '...' : ''}`, label: terminalText(c.label) })), [['id', 'ID'], ['label', 'LABEL'], ['alg', 'ALG'], ['createdAt', 'CREATED'], ['lastUsedAt', 'LAST USED']]) };
      }
      if (sub !== 'revoke') throw new BootstrapError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      const prefix = requireArg(ctx.args[1], 'CREDENTIAL_ID', this.usage);
      humanTerminal(ctx, 'Revoking a passkey');
      const matches = listCredentials(rt, ctx.env).filter((c) => c.id === prefix || (prefix.length >= 8 && c.id.startsWith(prefix.replace(/\.\.\.$/, ''))));
      if (matches.length !== 1) throw new BootstrapError(matches.length ? 'USAGE' : 'NOT_FOUND', matches.length ? 'That prefix matches several passkeys; give more characters' : 'No such passkey (bootstrap web credentials list)');
      const id = matches[0].id;
      const approver = await humanApprover(ctx, id.slice(-6), `Revoke web passkey "${matches[0].label}" (${id.slice(0, 16)}...)`);
      if (rt.approvals.remote) rt.approvals.remote.webauthnRevokeCredential(id, approver.passphrase);
      else mutateWebStore(ctx.env, (s) => { s.credentials = s.credentials.filter((c) => c.id !== id); });
      bumpSessionEpoch(ctx.env);
      rt.audit.record('web.credential.revoked', { keyRef: id.slice(0, 16), label: matches[0].label }, 'human');
      return { data: { revoked: id }, text: `Passkey revoked; every web session ended.` };
    },
  },
  'web totp': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'Enable or disable the TOTP sign-in fallback (human, interactive terminal, approver passphrase)',
    usage: 'bootstrap web totp enable | bootstrap web totp disable',
    details: 'Opt-in. TOTP sign-in also asks for the approver passphrase. A TOTP session can read and start or message missions, but every approval decision still needs a passkey confirmation. The secret is shown once on this terminal and kept in BOOTSTRAP_HOME/web (0600).',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'enable or disable', this.usage);
      if (!['enable', 'disable'].includes(sub)) throw new BootstrapError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      humanTerminal(ctx, 'Changing the TOTP fallback');
      const rt = runtime(ctx);
      await humanApprover(ctx, sub, sub === 'enable' ? 'Enable TOTP sign-in for the web UI' : 'Disable TOTP sign-in for the web UI');
      if (sub === 'disable') {
        mutateWebStore(ctx.env, (s) => { s.totp = null; });
        bumpSessionEpoch(ctx.env);
        rt.audit.record('web.totp.disabled', {}, 'human');
        return { data: { totp: false }, text: 'TOTP sign-in disabled; every web session ended.' };
      }
      const secret = newTotpSecret();
      mutateWebStore(ctx.env, (s) => { s.totp = { secret, lastCounter: -1 }; });
      rt.audit.record('web.totp.enabled', {}, 'human');
      process.stdout.write(`Add this to your authenticator app (shown once):\n\n    ${otpauthUri(secret)}\n\n    secret: ${secret}\n\n`);
      return { data: { totp: true }, text: 'TOTP sign-in enabled.' };
    },
  },
  'web sessions': {
    group: 'Web UI', class: 'SENSITIVE', summary: 'End every web UI session at once', usage: 'bootstrap web sessions revoke',
    async run(ctx) {
      const sub = requireArg(ctx.args[0], 'revoke', this.usage);
      if (sub !== 'revoke') throw new BootstrapError('USAGE', `Unknown subcommand ${terminalText(sub)}. Usage: ${this.usage}`);
      const inAgent = agentContext(ctx.env);
      if (inAgent) throw new BootstrapError('UNAUTHORIZED', `Web sessions cannot be managed from inside an agent session (${inAgent} is set).`);
      const epoch = bumpSessionEpoch(ctx.env);
      runtime(ctx).audit.record('web.sessions.revoked', { epoch }, 'human');
      return { data: { epoch }, text: 'Every web session ended; sign in again in the browser.' };
    },
  },
};
