// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { PlayCircle, ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import { useRuntime } from '../app/providers';
import { describeError } from '../services/api/errors';
import { selectors, useResource } from '../hooks/useResource';
import { Card, Mono } from '../components/shared/Card';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { aggregateVerification } from '../utils/status';
import { dateTime, relativeTime } from '../utils/format';
import { VERIFICATION_STATUSES } from '../types/domain';
import { N_, tr } from '../i18n';

const OVERALL = {
  PASS: { icon: ShieldCheck, text: N_('Every reported capability was verified and passed.'), cls: 'border-success/30', tile: 'bg-success/12 text-success' },
  FAIL: { icon: ShieldX, text: N_('At least one capability failed verification.'), cls: 'border-danger/35', tile: 'bg-danger/12 text-danger' },
  UNKNOWN: { icon: ShieldQuestion, text: N_('Not fully verified: some capabilities are UNKNOWN or were skipped. This is not a secure state.'), cls: 'border-dashed border-muted/60', tile: 'border border-dashed border-muted/70 text-muted' },
  SKIP: { icon: ShieldQuestion, text: N_('Verification was skipped.'), cls: 'border-dashed border-muted/60', tile: 'border border-dashed border-muted/70 text-muted' },
} as const;

/** How long a recorded isolation self-test stays valid (the runtime's SELF_TEST_MAX_AGE_MS). */
const SELF_TEST_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const SELF_TEST_SOON_MS = 24 * 3600 * 1000;

/**
 * The validity of the last isolation self-test (7 days, then the capabilities fall back to UNKNOWN)
 * and, for a signed-in person when the runtime offers it, a button that runs it on the runtime host.
 */
type Outcome = { kind: 'status' | 'alert'; text: string } | null;

function SelfTestPanel({ at, onDone, outcome, setOutcome }: { at: string | null; onDone: () => void; outcome: Outcome; setOutcome: (o: Outcome) => void }) {
  const { adapter } = useRuntime();
  const status = useResource(selectors.status);
  const session = useResource(selectors.session);
  const [running, setRunning] = useState(false);
  const can = adapter.mode === 'live' && status.status === 'success' && status.data.capabilities.securitySelfTest === true
    && session.status === 'success' && session.data.kind === 'human';
  const t = at ? Date.parse(at) : NaN;
  const until = Number.isNaN(t) ? null : t + SELF_TEST_MAX_AGE_MS;
  const left = until === null ? null : until - Date.now();
  const state = left === null ? 'never' : left <= 0 ? 'expired' : left <= SELF_TEST_SOON_MS ? 'soon' : 'valid';
  const text = state === 'never' ? tr('No isolation self-test is recorded: the isolation capabilities stay UNKNOWN until one runs.')
    : state === 'expired' ? tr('The last isolation self-test expired on {date}: the isolation capabilities are UNKNOWN again. Run it again.', { date: dateTime(new Date(until!).toISOString()) })
      : state === 'soon' ? tr('The last isolation self-test expires on {date}. Run it again soon.', { date: dateTime(new Date(until!).toISOString()) })
        : tr('The last isolation self-test is valid until {date}.', { date: dateTime(new Date(until!).toISOString()) });
  const run = async () => {
    setRunning(true); setOutcome(null);
    try {
      const r = await adapter.runSecuritySelfTest();
      const vals = Object.values(r.results);
      const pass = vals.filter((x) => x === 'PASS').length;
      setOutcome({ kind: 'status', text: r.recorded
        ? tr('Self-test finished: {pass} of {total} checks passed.', { pass, total: vals.length })
        : tr('Self-test finished, but its result could not be recorded: {pass} of {total} checks passed.', { pass, total: vals.length }) });
      onDone();
    } catch (e) {
      setOutcome({ kind: 'alert', text: tr('The self-test could not run: {error}', { error: describeError(e).message }) });
    } finally { setRunning(false); }
  };
  const tone = state === 'valid' ? 'text-faint' : state === 'soon' ? 'text-warning' : 'text-danger';
  return (
    <div className="mt-1 space-y-1" data-testid="self-test-panel" data-state={state}>
      <p className={`text-xs ${tone}`}>{text}</p>
      {can && (
        <button type="button" onClick={() => void run()} disabled={running} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-medium text-text transition-colors hover:bg-surface-3 disabled:opacity-60">
          <PlayCircle aria-hidden className="size-3.5 shrink-0" />
          <span>{running ? tr('Running the self-test (up to a minute)') : tr('Run the isolation self-test')}</span>
        </button>
      )}
      {outcome?.kind === 'status' && <p role="status" className="text-xs text-muted">{outcome.text}</p>}
      {outcome?.kind === 'alert' && <p role="alert" className="text-xs text-danger">{outcome.text}</p>}
    </div>
  );
}

export function SecurityPage() {
  const report = useResource(selectors.security);
  // Kept here: reloading the report after a run remounts the panel.
  const [outcome, setOutcome] = useState<Outcome>(null);
  return (
    <>
      <PageIntro>{tr('Security capabilities as verified by the runtime self-test. A capability is only shown as PASS when the runtime verified it. Run')} <Mono>kelvyron doctor</Mono> {tr('for a local check.')}</PageIntro>
      <Resource state={report} label={tr('Loading security report')}>
        {(r) => {
          const overall = aggregateVerification(r.capabilities.map((c) => c.status));
          const O = OVERALL[overall];
          const areas = [...new Set(r.capabilities.map((c) => c.area))];
          return (
            <div className="space-y-5">
              <section aria-label={tr('Overall security status')} data-overall={overall} className={`flex flex-wrap items-center gap-4 rounded-[var(--radius-card)] border bg-surface p-4 ${O.cls}`}>
                <span className={`grid size-11 shrink-0 place-items-center rounded-lg ${O.tile}`}><O.icon aria-hidden className="size-5.5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-text">{tr('Overall')} <StatusBadge status={overall} /></p>
                  <p className="mt-0.5 text-[13px] text-muted">{tr(O.text)}</p>
                  <p className="mt-1 text-xs tabular-nums text-faint">{tr('Last self-test: {when}', { when: r.selfTestAt ? `${dateTime(r.selfTestAt)} (${relativeTime(r.selfTestAt)})` : tr('never reported') })}</p>
                  <SelfTestPanel at={r.selfTestAt} onDone={report.reload} outcome={outcome} setOutcome={setOutcome} />
                </div>
                <dl className="flex divide-x divide-border rounded-lg border border-border">
                  {VERIFICATION_STATUSES.map((s) => (
                    <div key={s} className="min-w-16 px-3.5 py-2 text-center"><dd className="text-[18px] font-semibold tabular-nums text-text">{r.capabilities.filter((c) => c.status === s).length}</dd><dt className="text-[11px] text-faint">{s}</dt></div>
                  ))}
                </dl>
              </section>
              {r.capabilities.length === 0 ? <Card><EmptyState title={tr('No security capability reported')}>{tr('The security state is UNKNOWN.')}</EmptyState></Card> : (
                <div className="gap-5 lg:columns-2 2xl:columns-3">
                  {areas.map((area) => (
                    <Card key={area} title={area} bodyClassName="" className="mb-5 break-inside-avoid">
                      <ul className="divide-y divide-border">
                        {r.capabilities.filter((c) => c.area === area).map((c) => (
                          <li key={c.id} data-capability={c.id} className="flex items-start justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                              <p className="text-[13px] font-medium">{c.name}</p>
                              <p className="text-xs text-muted">{c.detail || tr('No detail reported.')}</p>
                              <p className="mt-0.5 text-[11.5px] tabular-nums text-faint">{c.verifiedAt ? tr('verified {when}', { when: relativeTime(c.verifiedAt) }) : tr('not verified')}</p>
                            </div>
                            <StatusBadge status={c.status} />
                          </li>
                        ))}
                      </ul>
                    </Card>
                  ))}
                </div>
              )}
              <div className="grid items-start gap-5 lg:grid-cols-2">
                <Card title={tr('Known vulnerabilities')}>
                  {r.knownVulnerabilities.length ? <ul className="space-y-1.5 text-[13px]">{r.knownVulnerabilities.map((v) => <li key={v} className="flex gap-2"><ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />{v}</li>)}</ul> : <p className="text-[13px] text-muted">{tr('None reported. This does not mean none exist.')}</p>}
                </Card>
                <Card title={tr('Residual risks')}>
                  {r.residualRisks.length ? <ul className="space-y-1.5 text-[13px]">{r.residualRisks.map((v) => <li key={v} className="flex gap-2"><ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />{v}</li>)}</ul> : <p className="text-[13px] text-muted">{tr('None reported.')}</p>}
                </Card>
              </div>
            </div>
          );
        }}
      </Resource>
    </>
  );
}
