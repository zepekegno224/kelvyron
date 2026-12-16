// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Fingerprint, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { useRuntime } from '../app/providers';
import { pageNavigation, workspaceOf } from '../app/workspace';
import { selectors, useResource } from '../hooks/useResource';
import { describeError } from '../services/api/errors';
import { Card, Mono } from '../components/shared/Card';
import { PageIntro } from '../components/shared/PageHeader';
import { visibleText } from '../utils/visible';
import { useAuthState } from '../hooks/useAuthState';
import { ApproverIdentityNotice } from '../components/security/ApproverIdentityNotice';
import { tr } from '../i18n';

/** Only same-app paths are followed after sign-in (no scheme, no protocol-relative URL). */
export function safeNext(next: string | null): string {
  return next && /^\/(?![/\\])[A-Za-z0-9/_?=&%.-]{0,300}$/.test(next) ? next : '/';
}

const INPUT = 'mt-1 h-9 w-full rounded-md border border-border bg-surface-2 px-2.5 text-[13px] text-text focus:border-primary focus:outline-none disabled:opacity-50';
const PRIMARY = 'flex h-9 items-center justify-center gap-2 rounded-md bg-primary-strong px-4 text-[13px] font-medium text-on-primary disabled:cursor-not-allowed disabled:opacity-50';

function Section({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return <Card title={<span className="flex items-center gap-2">{icon}{title}</span>}>{children}</Card>;
}

/**
 * Web sign-in. A passkey with user verification is the primary method. The first
 * passkey is enrolled with a one-time code printed by "kelvyron web enroll" plus the approver
 * passphrase. TOTP plus passphrase is an opt-in fallback; decisions always need a passkey.
 */
export function LoginPage() {
  const { adapter, refresh, workspaces } = useRuntime();
  const session = useResource(selectors.session);
  const auth = useAuthState();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enroll, setEnroll] = useState({ code: '', passphrase: '', label: '' });
  const [totp, setTotp] = useState({ code: '', passphrase: '' });
  const [unlock, setUnlock] = useState('');

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what); setError(null);
    try {
      await fn();
      setEnroll({ code: '', passphrase: '', label: '' }); setTotp({ code: '', passphrase: '' }); setUnlock('');
      refresh();
      // After signing out, stay on this page: the served UI reads through the session, so going back
      // to the previous page would only show "session missing" (found by the e2e run).
      if (what !== 'logout') {
        // Back to a project page: that is another workspace, so the page loads again (app/workspace.ts).
        if (workspaces && workspaceOf(next)) pageNavigation.replace(next);
        else navigate(next, { replace: true });
      }
    } catch (e) {
      const info = describeError(e); setError(`${info.title}: ${info.message}`);
    } finally { setBusy(null); }
  };

  if (adapter.mode === 'demo') {
    return (<><PageIntro>{tr('Demo mode has no sign-in: nothing can be approved or started here.')}</PageIntro></>);
  }
  const human = session.status === 'success' && session.data.kind === 'human';
  const a = auth.data;
  const submitEnroll = (e: FormEvent) => { e.preventDefault(); void run('enroll', () => adapter.enrollPasskey(enroll)); };
  const submitTotp = (e: FormEvent) => { e.preventDefault(); void run('totp', () => adapter.signInWithTotp(totp)); };
  // In-process mode, first sign-in after a server start: the sealed passkey store is opened with the
  // approver passphrase.
  const locked = a?.storeLocked === true;
  const submitPasskey = (e: FormEvent) => { e.preventDefault(); void run('passkey', () => adapter.signInWithPasskey(locked ? { passphrase: unlock } : {})); };

  return (
    <>
      <ApproverIdentityNotice auth={a} what={tr('web approval decisions and provider key changes')} />
      <PageIntro>{tr('Sign in to decide approvals and drive missions from this browser. Reading works with the local token; every action needs a signed-in person, and every approval decision a fresh passkey confirmation.')}</PageIntro>
      {error && <p role="alert" className="mb-4 rounded-md border border-danger/40 bg-danger/[0.06] p-3 text-[13px] text-danger">{error}</p>}
      {auth.error !== null && <p role="alert" className="mb-4 text-[13px] text-danger">{describeError(auth.error).message}</p>}
      {human && (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-md border border-success/40 bg-success/[0.06] p-3 text-[13px]">
          <ShieldCheck aria-hidden className="size-4 text-success" />{tr('Signed in as {name} ({method}).', { name: visibleText(session.data.principal ?? 'owner'), method: session.data.method === 'totp' ? 'TOTP' : tr('passkey') })}
          <button type="button" onClick={() => void run('logout', () => adapter.signOut())} className="ml-auto flex items-center gap-1 text-primary hover:underline"><LogOut aria-hidden className="size-3.5" />{tr('Sign out')}</button>
        </p>
      )}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section title={tr('Sign in with a passkey')} icon={<Fingerprint aria-hidden className="size-4" />}>
          {a && !a.enrolled ? (
            <p className="text-[13px] text-muted">{tr('No passkey is enrolled yet. Enroll one below first.')}</p>
          ) : (
            <form onSubmit={submitPasskey} className="space-y-3" aria-label={tr('Sign in with a passkey')}>
              <p className="text-[13px] text-muted">{tr('Your authenticator asks for your fingerprint, face or PIN (user verification is required).')}</p>
              {locked && (
                <label className="block text-xs text-muted" data-testid="unlock-passphrase">{tr('Approver passphrase (first sign-in since the server started: it unlocks the passkey store)')}
                  <input className={INPUT} type="password" value={unlock} onChange={(e) => setUnlock(e.target.value)} autoComplete="current-password" maxLength={1024} required disabled={!!busy} />
                </label>
              )}
              {a?.storeIntegrity === 'TAMPERED' && (
                <p role="alert" className="text-[13px] text-danger">{tr('The passkey store fails its integrity check: passkeys are refused. In your terminal, review')} <Mono>kelvyron web credentials list</Mono>{tr(', revoke what you do not recognise, then run')} <Mono>kelvyron web credentials seal</Mono>.</p>
              )}
              {a?.storeIntegrity === 'UNSEALED' && (
                <p role="alert" className="text-[13px] text-warning" data-testid="store-unsealed">{tr('The passkey store is not sealed yet (it was created before passkey sealing was added), so passkeys are refused until it is. Nothing indicates tampering. In your terminal, check that you recognise every passkey in')} <Mono>kelvyron web credentials list</Mono>{tr(', then run')} <Mono>kelvyron web credentials seal</Mono> {tr('(it asks your approver passphrase).')}</p>
              )}
              <button type="submit" className={PRIMARY} disabled={!!busy || !a || (locked && !unlock)}>
                <Fingerprint aria-hidden className="size-4" />{busy === 'passkey' ? tr('Waiting for the passkey...') : tr('Sign in with a passkey')}
              </button>
            </form>
          )}
        </Section>
        <Section title={tr('Enroll a passkey')} icon={<KeyRound aria-hidden className="size-4" />}>
          <form onSubmit={submitEnroll} className="space-y-3" aria-label={tr('Enroll a passkey')}>
            <p className="text-[13px] text-muted">
              {tr('In your own terminal run')} <Mono>kelvyron web enroll</Mono>. {tr('Type the one-time code it prints and your approver passphrase.')}
              {a && !a.enrollmentOpen && <span className="block text-faint">{tr('No enrollment code is active right now.')}</span>}
            </p>
            <label className="block text-xs text-muted">{tr('Enrollment code')}
              <input className={INPUT} value={enroll.code} onChange={(e) => setEnroll({ ...enroll, code: e.target.value })} autoComplete="one-time-code" spellCheck={false} maxLength={40} required disabled={!!busy} />
            </label>
            <label className="block text-xs text-muted">{tr('Approver passphrase')}
              <input className={INPUT} type="password" value={enroll.passphrase} onChange={(e) => setEnroll({ ...enroll, passphrase: e.target.value })} autoComplete="current-password" maxLength={1024} required disabled={!!busy} />
            </label>
            <label className="block text-xs text-muted">{tr('Name for this passkey (optional)')}
              <input className={INPUT} value={enroll.label} onChange={(e) => setEnroll({ ...enroll, label: e.target.value })} maxLength={64} disabled={!!busy} />
            </label>
            <button type="submit" className={PRIMARY} disabled={!!busy || !enroll.code.trim() || !enroll.passphrase}>{busy === 'enroll' ? tr('Waiting for the authenticator...') : tr('Create passkey')}</button>
            <p className="text-xs text-faint">{tr('More passkeys and revocation:')} <Mono>kelvyron web credentials list</Mono>, <Mono>kelvyron web credentials revoke ID</Mono>.</p>
          </form>
        </Section>
        {a?.totp && (
          <Section title={tr('Sign in with a one-time code (fallback)')} icon={<KeyRound aria-hidden className="size-4" />}>
            <form onSubmit={submitTotp} className="space-y-3" aria-label={tr('Sign in with a one-time code')}>
              <p className="text-[13px] text-muted">{tr('Code from your authenticator app plus the approver passphrase. Approval decisions still need a passkey.')}</p>
              <label className="block text-xs text-muted">{tr('6-digit code')}
                <input className={INPUT} inputMode="numeric" pattern="[0-9]{6}" value={totp.code} onChange={(e) => setTotp({ ...totp, code: e.target.value })} autoComplete="one-time-code" maxLength={6} required disabled={!!busy} />
              </label>
              <label className="block text-xs text-muted">{tr('Approver passphrase')}
                <input className={INPUT} type="password" value={totp.passphrase} onChange={(e) => setTotp({ ...totp, passphrase: e.target.value })} autoComplete="current-password" maxLength={1024} required disabled={!!busy} />
              </label>
              <button type="submit" className={PRIMARY} disabled={!!busy || !/^[0-9]{6}$/.test(totp.code) || !totp.passphrase}>{busy === 'totp' ? tr('Signing in...') : tr('Sign in')}</button>
            </form>
          </Section>
        )}
      </div>
      {a && <p className="mt-4 text-xs text-faint">{a.mode === 'daemon' ? tr('Passkeys are checked by the separate approval daemon for the site') : tr('Passkeys are checked by the local runtime for the site')} <Mono>{a.rpId != null ? visibleText(a.rpId) : tr('unknown')}</Mono>. {tr('Open this interface at http://localhost, not at an IP address.')}</p>}
    </>
  );
}
