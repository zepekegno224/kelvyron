// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Fingerprint, KeyRound, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { useAdapterQuery } from '../control/useQuery';
import { describeError } from '../../services/api/errors';
import type { PreparedProviderChange, ProviderChangeRequest } from '../../services/api/adapter';
import type { ProviderConfigRow, ProviderSetting, ProviderSettings } from '../../types/domain';
import { Card, Mono } from '../shared/Card';
import { ErrorState, Loading } from '../shared/states';
import { dateTime } from '../../utils/format';
import { visibleText } from '../../utils/visible';
import { stillChecking } from '../../utils/access';
import { N_, tr, trn } from '../../i18n';

// Provider configuration from the web UI. Keys are write-only: the page never receives
// one back, only whether it is set, at most its last 4 characters and when it changed. Every change
// (a key or a setting) is prepared by the runtime, shown field by field, and confirmed with a passkey
// over exactly that change. Security settings (sandbox, approver, commands) are not offered.

const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const INPUT = 'mt-1 h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';
type SettingValue = string | number | string[] | null;

function yesNo(v: boolean | null) { return v === null ? tr('unknown') : v ? tr('yes') : tr('no'); }

function keyState(p: ProviderConfigRow): string {
  const k = p.key;
  if (!k) return p.kind === 'agent' ? tr('managed by the agent CLI') : tr('no key needed');
  if (k.source === 'environment') return tr('set in the environment ({variable})', { variable: k.variable }) + (k.stored ? tr('; a stored key is ignored while it is set') : '');
  const where = k.protection === 'daemon' ? tr('held by the approval daemon') : k.protection === 'keyring' ? tr('encrypted, keyring') : k.protection === 'file' ? tr('NOT encrypted: no usable keyring') : '';
  if (k.stored) return tr('stored') + (where ? ` (${where})` : '') + (k.last4 ? tr(', ending in {last4}', { last4: k.last4 }) : '') + (k.updatedAt ? tr(', changed {when}', { when: dateTime(k.updatedAt) }) : '');
  return tr('not set');
}

/** Exactly what the passkey will sign. A key appears only as its length, last 4 characters and SHA-256. */
function SignedChange({ p }: { p: PreparedProviderChange }) {
  const c = p.binding.change;
  const rows: [string, string][] = [];
  if (c.type === 'SETTINGS') {
    rows.push([tr('Change'), tr('Provider settings (global config)')]);
    for (const [k, v] of Object.entries(c.values)) rows.push([k, v === null ? tr('default / none') : Array.isArray(v) ? v.join(', ') : String(v)]);
  } else {
    rows.push([tr('Change'), c.type === 'SET_KEY' ? tr('Set API key') : tr('Remove stored API key')], [tr('Provider'), c.provider], [tr('Variable'), c.variable]);
    if (c.type === 'SET_KEY') rows.push([tr('Key'), trn(c.length, '{n} character', '{n} characters') + (c.last4 ? tr(', ending in {last4}', { last4: c.last4 }) : ` (${tr('too short to show its end')})`)], [tr('Key SHA-256'), c.valueSha256]);
  }
  rows.push([tr('Site (RP id)'), p.binding.rpId], [tr('Confirm before'), dateTime(p.binding.notAfter)]);
  return (
    <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1.5 text-[13px]" data-testid="signed-change">
      {rows.map(([k, v]) => (<Fragment key={k}><dt className="break-all text-faint">{visibleText(k)}</dt><dd className="min-w-0 break-all font-mono text-[12.5px]">{visibleText(v)}</dd></Fragment>))}
    </dl>
  );
}

function initialValue(s: ProviderSetting): string {
  if (s.value === null) return '';
  return Array.isArray(s.value) ? s.value.join(', ') : String(s.value);
}
/** Text typed in a setting field to the JSON value sent (validated again by the runtime). */
function parseValue(s: ProviderSetting, text: string): SettingValue {
  const t = text.trim();
  if (t === '') return s.nullable ? null : '';
  if (s.kind === 'order') return t.split(',').map((x) => x.trim()).filter(Boolean);
  if (s.kind === 'int' || s.kind === 'usd') return Number(t);
  return t;
}

function SettingField({ s, value, onChange, disabled }: { s: ProviderSetting; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const id = `setting-${s.path.replace(/[^A-Za-z0-9-]/g, '-')}`;
  const hint = s.kind === 'order' ? tr('Comma-separated, from: {options}', { options: s.options.join(', ') })
    : s.kind === 'int' || s.kind === 'usd' ? tr('{min} to {max}', { min: s.min ?? '', max: s.max ?? '' }) + (s.nullable ? tr(', empty for none') : '')
    : s.kind === 'loopbackUrl' ? tr('https, or http to a loopback address; empty for the default') : s.kind === 'model' ? (s.builtin ? tr('Empty for the built-in model: {model}', { model: s.builtin }) : tr('Empty for the provider default')) : '';
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-xs text-muted">{s.label}</label>
      {s.kind === 'choice' ? (
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={INPUT}>
          {s.nullable && <option value="">{tr('not set')}</option>}
          {s.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} inputMode={s.kind === 'int' || s.kind === 'usd' ? 'decimal' : undefined} aria-describedby={hint ? `${id}-hint` : undefined} className={INPUT} autoComplete="off" spellCheck={false} />
      )}
      {hint && <p id={`${id}-hint`} className="mt-0.5 text-[11.5px] text-faint">{hint}</p>}
      <p className="mt-0.5 font-mono text-[11px] text-faint">{s.path}</p>
    </div>
  );
}

function Editor({ view, onSaved, why, signIn }: { view: ProviderSettings; onSaved: () => void; why: string | null; signIn: boolean }) {
  const { adapter } = useRuntime();
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [prepared, setPrepared] = useState<PreparedProviderChange | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const enabled = why === null;
  const locked = !enabled || !!busy || !!prepared;

  const prepare = async (req: ProviderChangeRequest) => {
    setBusy('prepare'); setError(null); setDone(null);
    try { setPrepared(await adapter.prepareProviderChange(req)); } catch (e) { const i = describeError(e); setError(`${i.title}: ${i.message}`); } finally { setBusy(null); }
  };
  const clearKeys = () => setKeys({});
  const confirm = async () => {
    if (!prepared) return;
    setBusy('confirm'); setError(null);
    try {
      const saved = await adapter.confirmProviderChange(prepared);
      const c = prepared.binding.change;
      setDone(c.type === 'SETTINGS' ? tr('The runtime saved the settings.')
        : c.type === 'SET_KEY' ? tr('The runtime stored the {provider} key.', { provider: c.provider }) + (saved.warning ? ` ${tr('Warning: {warning}', { warning: saved.warning })}` : '')
        : tr('The runtime removed the stored {provider} key.', { provider: c.provider }));
      if (c.type === 'SETTINGS') setEdits({});
      onSaved();
    } catch (e) { const i = describeError(e); setError(`${i.title}: ${i.message}`); } finally { setPrepared(null); clearKeys(); setBusy(null); }
  };
  const changed = Object.fromEntries(view.settings.filter((s) => edits[s.path] !== undefined && edits[s.path] !== initialValue(s)).map((s) => [s.path, parseValue(s, edits[s.path])]));
  const keyed = view.providers.filter((p) => p.key);

  return (
    <div className="space-y-4">
      {!enabled && (
        <p className="flex gap-2 rounded-md bg-surface-2 p-2.5 text-[13px] text-muted" data-testid="provider-config-unavailable">
          <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{why}{signIn && <> <Link to={`/login?next=${encodeURIComponent('/providers')}`} className="font-medium text-primary hover:underline">{tr('Sign in')}</Link></>}</span>
        </p>
      )}
      <section aria-labelledby="provider-keys">
        <h3 id="provider-keys" className="mb-2 text-[13px] font-semibold">{tr('API keys')}</h3>
        <div className="grid gap-3 md:grid-cols-2">
          {keyed.map((p) => (
            <form key={p.id} className="space-y-2 rounded-lg border border-border p-3" aria-label={tr('API key for {provider}', { provider: p.id })} onSubmit={(e) => { e.preventDefault(); void prepare({ type: 'SET_KEY', provider: p.id, value: keys[p.id] ?? '' }); }}>
              <p className="flex items-center gap-1.5 text-[13px] font-medium"><KeyRound aria-hidden className="size-3.5 text-faint" />{p.id}</p>
              <p className="text-xs text-muted" data-testid={`key-state-${p.id}`}>{keyState(p)}</p>
              <label className="block text-xs text-muted">{tr('New key for {variable}', { variable: p.key?.variable ?? '' })}
                <input type="password" autoComplete="off" spellCheck={false} maxLength={512} value={keys[p.id] ?? ''} onChange={(e) => setKeys({ ...keys, [p.id]: e.target.value })} disabled={locked} className={INPUT} />
              </label>
              <div className="flex gap-2">
                <button type="submit" disabled={locked || (keys[p.id] ?? '').trim().length < 8} className={`${BUTTON} bg-primary-strong text-on-primary`}>{p.key?.stored ? tr('Replace key') : tr('Save key')}</button>
                {p.key?.stored && <button type="button" disabled={locked} onClick={() => prepare({ type: 'REMOVE_KEY', provider: p.id })} className={`${BUTTON} border border-danger/40 text-danger`}>{tr('Remove stored key')}</button>}
              </div>
            </form>
          ))}
        </div>
      </section>
      <section aria-labelledby="provider-settings">
        <h3 id="provider-settings" className="mb-2 text-[13px] font-semibold">{tr('Settings')}</h3>
        <form aria-label={tr('Provider settings')} onSubmit={(e) => { e.preventDefault(); void prepare({ type: 'SETTINGS', values: changed }); }} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {view.settings.map((s) => <SettingField key={s.path} s={s} value={edits[s.path] ?? initialValue(s)} onChange={(v) => setEdits({ ...edits, [s.path]: v })} disabled={locked} />)}
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={locked || Object.keys(changed).length === 0} className={`${BUTTON} bg-primary-strong text-on-primary`}>{Object.keys(changed).length === 0 ? tr('Review changes') : trn(Object.keys(changed).length, 'Review {n} change', 'Review {n} changes')}</button>
            <button type="button" disabled={locked || Object.keys(edits).length === 0} onClick={() => setEdits({})} className={`${BUTTON} border border-border-strong`}>{tr('Reset')}</button>
          </div>
        </form>
      </section>
      {prepared && (
        <div role="alertdialog" aria-modal="false" aria-labelledby="confirm-provider-title" aria-describedby="confirm-provider-desc" data-testid="provider-confirm"
          className="space-y-3 rounded-md border border-warning/35 bg-warning/[0.06] p-3 text-[13px]">
          <p id="confirm-provider-title" className="font-semibold">{tr('Confirm this provider change')}</p>
          <p id="confirm-provider-desc" className="text-muted">{tr('Your passkey will sign exactly these fields. The key itself is never part of them, is sent only after you confirm, and is never shown again.')}</p>
          <SignedChange p={prepared} />
          {prepared.digestVerified ? (
            <p className="flex items-center gap-1.5 text-xs text-success" data-testid="provider-digest-ok"><ShieldCheck aria-hidden className="size-3.5" />{tr('Checked in this browser: the passkey challenge is the digest of these fields.')}</p>
          ) : (
            <p role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-danger"><ShieldAlert aria-hidden className="size-3.5" />{tr('The confirmation does not match your change. Do not continue.')}</p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={confirm} disabled={!!busy || !prepared.digestVerified} className={`${BUTTON} flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
              <Fingerprint aria-hidden className="size-3.5" />{busy === 'confirm' ? tr('Waiting for the passkey...') : tr('Confirm with passkey')}
            </button>
            <button type="button" onClick={() => { setPrepared(null); clearKeys(); }} disabled={busy === 'confirm'} className={`${BUTTON} border border-border-strong`}>{tr('Cancel')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {done && <p role="status" className="text-[13px] text-success">{done}</p>}
    </div>
  );
}

/** Providers, how each is authenticated, key state, and the editable settings. */
export function ProviderConfig() {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const q = useAdapterQuery('provider-settings', (a) => a.getProviderSettings());
  const checking = stillChecking(status, session);
  let why: string | null = null; let signIn = false;
  if (adapter.mode === 'demo') why = tr('Demo mode: provider keys and settings cannot be changed.');
  else if (checking) why = checking;
  else if (status.status !== 'success') why = tr('The runtime API is unavailable, so changes cannot be sent.');
  else if (!status.data.capabilities.providerConfig) why = tr('The runtime does not accept provider changes over HTTP. Use the global config and environment variables.');
  else if (session.status !== 'success' || session.data.kind !== 'human') { why = tr('Sign in with a passkey to change provider keys or settings. The read-only access used for viewing can never change them.'); signIn = true; }
  else if (q.status === 'success' && !q.data.writable) why = q.data.notWritableReason ?? tr('Provider changes are not possible right now.');
  return (
    <Card title={tr('Configuration')} bodyClassName="space-y-4 p-4">
      {q.status === 'loading' || q.status === 'idle' ? <Loading label={tr('Loading provider configuration')} />
        : q.status === 'error' ? <ErrorState error={q.error} onRetry={q.reload} /> : (
          <>
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-[13px]" data-testid="provider-config-table">
                <thead className="text-xs text-faint"><tr>{[N_('Provider'), N_('Kind'), N_('Detected'), N_('Authenticated'), N_('Method'), N_('Key')].map((h) => <th key={h} scope="col" className="pb-1.5 pr-3 font-medium">{tr(h)}</th>)}</tr></thead>
                <tbody>
                  {q.data.providers.map((p) => (
                    <tr key={p.id} className="border-t border-border align-top">
                      <th scope="row" className="py-1.5 pr-3 font-mono text-[12.5px] font-normal">{p.id}</th>
                      <td className="py-1.5 pr-3">{p.kind}</td>
                      <td className="py-1.5 pr-3">{yesNo(p.detected)}</td>
                      <td className="py-1.5 pr-3">{yesNo(p.authenticated)}{p.lastCheckAt && <span className="block text-xs text-faint">{tr('checked {when}', { when: dateTime(p.lastCheckAt) })}</span>}</td>
                      <td className="py-1.5 pr-3 text-muted">{p.method}</td>
                      <td className="py-1.5 text-muted">{keyState(p)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {q.data.storeError && <p role="alert" className="text-[13px] text-danger">{tr('Stored keys are ignored: {error}', { error: q.data.storeError })}</p>}
            {q.data.storeWarning && <p role="alert" className="text-[13px] text-warning" data-testid="key-store-warning">{q.data.storeWarning}</p>}
            {q.data.keyStorage && <p className="text-xs text-muted" data-testid="key-storage">{q.data.keyStorage}</p>}
            <p className="text-xs text-muted">{q.data.note} {tr('Detection and authentication come from the last')} <Mono>kelvyron provider check</Mono>{tr('; this page never runs a provider.')}</p>
            <Editor view={q.data} onSaved={q.reload} why={why} signIn={signIn} />
          </>
        )}
    </Card>
  );
}
