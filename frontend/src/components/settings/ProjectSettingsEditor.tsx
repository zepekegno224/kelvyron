// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { Fingerprint, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRuntime } from '../../app/providers';
import { selectors, useResource } from '../../hooks/useResource';
import { useAdapterQuery } from '../control/useQuery';
import { describeError } from '../../services/api/errors';
import type { PreparedProjectSettingsChange } from '../../services/api/adapter';
import type { ProjectSetting, ProjectSettings } from '../../types/domain';
import { Card } from '../shared/Card';
import { ErrorState, Loading } from '../shared/states';
import { dateTime } from '../../utils/format';
import { visibleText } from '../../utils/visible';
import { stillChecking } from '../../utils/access';
import { N_, tr, trn } from '../../i18n';

// Project settings and agent roles from the Settings page (GET /settings). Each change is prepared by
// the runtime, shown value by value, and confirmed with a passkey over exactly that change, as on the
// Providers page. Security settings, commands and network destinations are not offered.

const BUTTON = 'h-8 rounded-md px-3 text-[13px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const INPUT = 'mt-1 h-8 w-full rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';
type Value = string | number | null;

const SECTION_TITLE: Record<ProjectSetting['section'], string> = { project: N_('Project'), execution: N_('Task execution'), deliverables: N_('Exported documents') };
const LABEL: Record<string, string> = {
  mode: N_('Operating mode'), language: N_('Language of AI output and agent missions'), 'resources.maxRetries': N_('Retries after a failed task'),
  'resources.taskTimeoutMs': N_('Task timeout (minutes)'), 'deliverables.export.organization': N_('Organization on exported documents'),
  'deliverables.export.accentColor': N_('Accent color of exported documents'), 'deliverables.export.language': N_('Language of exported documents'),
  'deliverables.export.evidence': N_('Evidence levels in exported documents'),
};
const OPTION: Record<string, string> = {
  GENERIC_MODE: N_('Generic'), PROJECT_MODE: N_('Software project'), STARTUP_MODE: N_('Startup'), CUSTOM_MODE: N_('Custom'),
  en: 'English', fr: 'Français', annex: N_('In an annex'), inline: N_('Next to each statement'), none: N_('Left out'),
};
const labelOf = (s: ProjectSetting) => (Object.hasOwn(LABEL, s.path) ? tr(LABEL[s.path]) : s.label);
const optionOf = (o: string) => (Object.hasOwn(OPTION, o) ? tr(OPTION[o]) : o);

const initial = (s: ProjectSetting): string => (s.value === null ? '' : String(s.value));
/** Text of a field to the value sent (checked again by the runtime). */
function parse(s: ProjectSetting, text: string): Value {
  const t = text.trim();
  if (t === '') return s.nullable ? null : '';
  if (s.kind === 'int' || s.kind === 'minutes') return Number(t);
  return t;
}
function shownValue(s: ProjectSetting | undefined, v: Value): string {
  if (v === null) return tr('not set');
  if (!s) return String(v);
  if (s.kind === 'choice') return optionOf(String(v));
  if (s.kind === 'minutes') return trn(Number(v), '{n} minute', '{n} minutes');
  return String(v);
}

function Field({ s, value, onChange, disabled }: { s: ProjectSetting; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const id = `project-setting-${s.path.replace(/[^A-Za-z0-9-]/g, '-')}`;
  const hint = s.kind === 'int' || s.kind === 'minutes' ? tr('{min} to {max}', { min: s.min ?? '', max: s.max ?? '' })
    : s.kind === 'color' ? tr('A color such as #1F6FEB') : s.kind === 'text' && s.nullable ? tr('Empty for none') : '';
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-xs text-muted">{labelOf(s)}</label>
      {s.kind === 'choice' ? (
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={INPUT}>
          {(s.nullable || value === '') && <option value="">{tr('not set')}</option>}
          {s.options.map((o) => <option key={o} value={o}>{optionOf(o)}</option>)}
        </select>
      ) : s.kind === 'color' ? (
        <span className="mt-1 flex items-center gap-2">
          <input type="color" aria-label={tr('Pick {name}', { name: labelOf(s) })} value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value.toUpperCase())} disabled={disabled} className="h-8 w-10 shrink-0 cursor-pointer rounded border border-border bg-surface-2 disabled:cursor-not-allowed" />
          <input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} maxLength={7} aria-describedby={`${id}-hint`} className={`${INPUT} mt-0 font-mono`} autoComplete="off" spellCheck={false} />
        </span>
      ) : (
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} maxLength={s.maxLength ?? 12}
          inputMode={s.kind === 'int' || s.kind === 'minutes' ? 'numeric' : undefined} aria-describedby={hint ? `${id}-hint` : undefined} className={INPUT} autoComplete="off" spellCheck={false} />
      )}
      {hint && <p id={`${id}-hint`} className="mt-0.5 text-[11.5px] text-faint">{hint}</p>}
    </div>
  );
}

/** Exactly what the passkey will sign. */
function SignedChange({ p, view }: { p: PreparedProjectSettingsChange; view: ProjectSettings }) {
  const c = p.binding.change;
  const rows: [string, string][] = [];
  for (const [k, v] of Object.entries(c.values ?? {})) { const s = view.settings.find((x) => x.path === k); rows.push([s ? labelOf(s) : k, shownValue(s, v)]); }
  for (const [id, on] of Object.entries(c.agents ?? {})) rows.push([tr('Agent {id}', { id }), on ? tr('on') : tr('off')]);
  rows.push([tr('Site (RP id)'), p.binding.rpId], [tr('Confirm before'), dateTime(p.binding.notAfter)]);
  return (
    <dl className="grid grid-cols-[minmax(9rem,16rem)_1fr] gap-x-3 gap-y-1.5 text-[13px]" data-testid="settings-signed-change">
      {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-faint">{visibleText(k)}</dt><dd className="min-w-0 break-all font-mono text-[12.5px]">{visibleText(v)}</dd></Fragment>))}
    </dl>
  );
}

function Editor({ view, onSaved, why, signIn }: { view: ProjectSettings; onSaved: () => void; why: string | null; signIn: boolean }) {
  const { adapter, refresh } = useRuntime();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [agents, setAgents] = useState<Record<string, boolean>>({});
  const [prepared, setPrepared] = useState<PreparedProjectSettingsChange | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const locked = why !== null || !!busy || !!prepared;
  const values = Object.fromEntries(view.settings.filter((s) => edits[s.path] !== undefined && edits[s.path] !== initial(s)).map((s) => [s.path, parse(s, edits[s.path])]));
  const agentChanges = Object.fromEntries(Object.entries(agents).filter(([id, on]) => view.agents.find((a) => a.id === id)?.on !== on));
  const count = Object.keys(values).length + Object.keys(agentChanges).length;

  const prepare = async () => {
    setBusy('prepare'); setError(null); setDone(null);
    try { setPrepared(await adapter.prepareProjectSettingsChange({ values, agents: agentChanges })); }
    catch (e) { const i = describeError(e); setError(`${i.title}: ${i.message}`); } finally { setBusy(null); }
  };
  const confirm = async () => {
    if (!prepared) return;
    setBusy('confirm'); setError(null);
    try { await adapter.confirmProjectSettingsChange(prepared); setDone(tr('The runtime saved the settings.')); setEdits({}); setAgents({}); onSaved(); refresh(); }
    catch (e) { const i = describeError(e); setError(`${i.title}: ${i.message}`); } finally { setPrepared(null); setBusy(null); }
  };
  const sections = (['project', 'execution', 'deliverables'] as const).map((sec) => [sec, view.settings.filter((s) => s.section === sec)] as const).filter(([, l]) => l.length);

  return (
    <form className="space-y-5" aria-label={tr('Project settings')} onSubmit={(e) => { e.preventDefault(); void prepare(); }} data-testid="project-settings">
      {why !== null && (
        <p className="flex gap-2 rounded-md bg-surface-2 p-2.5 text-[13px] text-muted" data-testid="project-settings-unavailable">
          <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{why}{signIn && <> <Link to={`/login?next=${encodeURIComponent('/settings')}`} className="font-medium text-primary hover:underline">{tr('Sign in')}</Link></>}</span>
        </p>
      )}
      {sections.map(([sec, list]) => (
        <fieldset key={sec} className="space-y-2">
          <legend className="mb-1 text-[13px] font-semibold">{tr(SECTION_TITLE[sec])}</legend>
          <div className="grid gap-3 md:grid-cols-2">
            {list.map((s) => <Field key={s.path} s={s} value={edits[s.path] ?? initial(s)} onChange={(v) => setEdits({ ...edits, [s.path]: v })} disabled={locked} />)}
          </div>
        </fieldset>
      ))}
      {view.agents.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-semibold">{tr('Agents')}</legend>
          <p className="text-xs text-muted">{tr('An agent that is off is never chosen for a task. An agent at work can be turned off once its task is finished.')}</p>
          <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {view.agents.map((a) => {
              const on = agents[a.id] ?? a.on;
              const id = `agent-on-${a.id.replace(/[^A-Za-z0-9-]/g, '-')}`;
              const stuck = a.busy && on;
              return (
                <li key={a.id} className="flex items-center gap-2 py-1">
                  <input id={id} type="checkbox" checked={on} disabled={locked || stuck} onChange={(e) => setAgents({ ...agents, [a.id]: e.target.checked })} className="size-4 accent-[var(--color-primary)] disabled:cursor-not-allowed" />
                  <label htmlFor={id} className="min-w-0 flex-1 text-[13px]">
                    <span className="font-medium">{a.name}</span> <span className="font-mono text-[11.5px] text-faint">{a.id}</span>
                    {stuck && <span className="block text-[11.5px] text-muted">{tr('At work, cannot be turned off now')}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={locked || count === 0} className={`${BUTTON} bg-primary-strong text-on-primary`}>{count === 0 ? tr('Review changes') : trn(count, 'Review {n} change', 'Review {n} changes')}</button>
        <button type="button" disabled={locked || (Object.keys(edits).length === 0 && Object.keys(agents).length === 0)} onClick={() => { setEdits({}); setAgents({}); }} className={`${BUTTON} border border-border-strong`}>{tr('Reset')}</button>
      </div>
      {prepared && (
        <div role="alertdialog" aria-modal="false" aria-labelledby="confirm-settings-title" aria-describedby="confirm-settings-desc" data-testid="settings-confirm"
          className="space-y-3 rounded-md border border-warning/35 bg-warning/[0.06] p-3 text-[13px]">
          <p id="confirm-settings-title" className="font-semibold">{tr('Confirm these settings')}</p>
          <p id="confirm-settings-desc" className="text-muted">{tr('Your passkey will sign exactly these values.')}</p>
          <SignedChange p={prepared} view={view} />
          {prepared.digestVerified ? (
            <p className="flex items-center gap-1.5 text-xs text-success" data-testid="settings-digest-ok"><ShieldCheck aria-hidden className="size-3.5" />{tr('Checked in this browser: the passkey challenge is the digest of these fields.')}</p>
          ) : (
            <p role="alert" className="flex items-center gap-1.5 text-xs font-semibold text-danger"><ShieldAlert aria-hidden className="size-3.5" />{tr('The confirmation does not match your change. Do not continue.')}</p>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={() => { void confirm(); }} disabled={!!busy || !prepared.digestVerified} className={`${BUTTON} flex items-center gap-1.5 bg-primary-strong text-on-primary`}>
              <Fingerprint aria-hidden className="size-3.5" />{busy === 'confirm' ? tr('Waiting for the passkey...') : tr('Confirm with passkey')}
            </button>
            <button type="button" onClick={() => setPrepared(null)} disabled={busy === 'confirm'} className={`${BUTTON} border border-border-strong`}>{tr('Cancel')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {done && <p role="status" className="text-[13px] text-success">{done}</p>}
    </form>
  );
}

/** The project settings a signed-in person may change, with a passkey per change. */
export function ProjectSettingsEditor() {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const q = useAdapterQuery('project-settings', (a) => a.getProjectSettings());
  const checking = stillChecking(status, session);
  let why: string | null = null; let signIn = false;
  if (adapter.mode === 'demo') why = tr('Demo mode: settings cannot be changed.');
  else if (checking) why = checking;
  else if (status.status !== 'success') why = tr('The runtime API is unavailable, so changes cannot be sent.');
  else if (!status.data.capabilities.projectSettings) why = tr('This runtime does not accept settings changes over HTTP. Use the CLI.');
  else if (session.status !== 'success' || session.data.kind !== 'human') { why = tr('Sign in with a passkey to change settings. The read-only access used for viewing can never change them.'); signIn = true; }
  else if (q.status === 'success' && !q.data.writable) why = q.data.notWritableReason ?? tr('Settings cannot be changed right now.');
  return (
    <Card title={tr('Project settings')} bodyClassName="space-y-3 p-4">
      {q.status === 'loading' || q.status === 'idle' ? <Loading label={tr('Loading settings')} />
        : q.status === 'error' ? <ErrorState error={q.error} onRetry={q.reload} /> : (
          <>
            <p className="text-xs text-muted">{tr('Saved in the project configuration, as kelvyron config set and kelvyron mode set do. Each change is confirmed with your passkey.')}</p>
            <Editor view={q.data} onSaved={q.reload} why={why} signIn={signIn} />
          </>
        )}
    </Card>
  );
}
