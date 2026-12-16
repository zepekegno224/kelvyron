// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Check, Copy, Printer } from 'lucide-react';
import type { ActivityEvent, Approval, Provider, RuntimeStatus, SecurityReport, Task, WorkflowRun } from '../types/domain';
import { selectors, useResource, type ResourceState } from '../hooks/useResource';
import { ErrorState, Loading } from '../components/shared/states';
import { WorkItemList } from '../components/shared/AttentionWork';
import { StatusBadge } from '../components/shared/StatusBadge';
import { RiskTag, isHighRisk } from '../components/approvals/ApprovalCard';
import { deriveStageStates } from '../components/workflows/stageState';
import { runHref } from '../components/control/trace';
import { dateTime, relativeTime } from '../utils/format';
import { aggregateVerification } from '../utils/status';
import { LAST_VISIT_KEY, PLAIN_RISK, briefToText, buildBrief, decisionOrder, runSentence, sentence } from '../utils/brief';
import { N_, tr, trn } from '../i18n';
import { runtimeText } from '../i18n/runtime';
import { useRuntime } from '../app/providers';

function useLastVisit(): number | null {
  const [previous] = useState<number | null>(() => {
    try { const v = Number(window.localStorage.getItem(LAST_VISIT_KEY)); return Number.isFinite(v) && v > 0 ? v : null; } catch { return null; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(LAST_VISIT_KEY, String(Date.now())); } catch { /* storage unavailable */ }
  }, []);
  return previous;
}

/**
 * One tab panel of the Home page. Inactive panels carry `hidden`, so they leave the accessibility
 * tree and the layout; print CSS shows every panel so a printout stays complete.
 */
function Section({ id, title, lede, active, children }: { id: string; title: string; lede?: ReactNode; active: boolean; children: ReactNode }) {
  return (
    <section id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab`} hidden={!active} tabIndex={0} data-home-card
      className="min-w-0 rounded-[var(--radius-card)] border border-border bg-surface p-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:p-6 print:mt-8 print:rounded-none print:border-0 print:border-t print:border-border-strong print:p-0 print:pt-5">
      <h2 id={id} className="text-[18px] font-semibold tracking-[-0.01em] text-text">{title}</h2>
      {lede && <p className="mt-1 text-[13.5px] text-muted">{lede}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted">{children}</p>;
const ACTION_LINK = 'font-medium text-primary underline underline-offset-2 hover:no-underline';

/** Thin progress cue, announced as "n of N steps done". */
function StepCue({ run }: { run: WorkflowRun }) {
  const total = run.stages.length;
  if (!total) return null;
  const states = deriveStageStates(run.stages, run.blockers);
  const done = run.stages.filter((s) => states.get(s.key) === 'done').length;
  const tone = run.status === 'FAILED' ? 'bg-danger' : run.status === 'BLOCKED' ? 'bg-warning' : 'bg-primary';
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span role="progressbar" aria-label={tr('{name}: {done} of {total} steps done', { name: run.name, done, total })} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}
        className="inline-flex h-1.5 w-20 gap-px overflow-hidden rounded-full bg-surface-3 print:border print:border-border-strong">
        {run.stages.map((s, i) => <span key={s.key} className={`flex-1 ${i < done ? tone : ''}`} />)}
      </span>
      <span aria-hidden className="text-[12.5px] tabular-nums text-muted">{done}/{total}</span>
    </span>
  );
}

/** One item of "Needs you now": a coloured edge carries the risk, the text says it in words. */
function NeedItem({ edge, children }: { edge: string; children: ReactNode }) {
  return <li className={`border-l-[3px] pl-4 ${edge}`}>{children}</li>;
}

function DecisionItem({ a, task }: { a: Approval; task: Task | undefined }) {
  const high = a.class === 'DESTRUCTIVE' || a.class === 'EXTERNAL';
  return (
    <NeedItem edge={a.class === 'DESTRUCTIVE' ? 'border-danger' : high ? 'border-warning' : 'border-border-strong'}>
      <p>
        <RiskTag cls={a.class} />{' '}
        <strong className="font-semibold">{a.requestedBy}</strong> {tr('asks to run')} <code className="rounded bg-surface-2 px-1 font-mono text-[0.88em]">{a.action}</code> {tr('on')}{' '}
        <code className="break-words rounded bg-surface-2 px-1 font-mono text-[0.88em]">{a.target}</code>. {tr('This {risk}', { risk: tr(PLAIN_RISK[a.class]) })}
        {high && <span className="font-semibold"> ({tr('high risk')})</span>}.{' '}
        <span className="text-muted">{a.expiresAt ? tr('Expires {when}.', { when: relativeTime(a.expiresAt) }) : tr('No deadline.')}</span>
      </p>
      <p className="text-[13.5px] text-muted">
        {tr('Scope: {scope}. Requested {when}', { scope: a.scope, when: relativeTime(a.requestedAt) })}
        {task && <> {tr('for')} <Link to={`/tasks?id=${encodeURIComponent(task.id)}`} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">{task.title}</Link></>}.
      </p>
      <p className="mt-0.5 text-[14.5px] print:hidden"><Link to={`/approvals?id=${encodeURIComponent(a.id)}`} className={ACTION_LINK}>{tr('Read the full request and decide')}<span className="sr-only">: {tr('{by}, {action} on {target}', { by: a.requestedBy, action: a.action, target: a.target })}</span></Link></p>
    </NeedItem>
  );
}

function EventList({ events, label }: { events: ActivityEvent[]; label: string }) {
  return (
    <ul aria-label={label} className="space-y-1.5">
      {events.map((e) => (
        <li key={e.id} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3">
          <time dateTime={e.at} title={dateTime(e.at)} className="pt-[3px] text-[13px] tabular-nums text-muted">{relativeTime(e.at)}</time>
          <span className="break-words">{sentence(e.message)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Tabs of the Home page: URL key (`?tab=`), element id and label, in urgency order. */
const SECTIONS = [
  ['needs', 'home-decisions', N_('Needs you now')],
  ['projects', 'home-projects', N_('Where projects stand')],
  ['changes', 'home-changes', N_('What changed')],
  ['next', 'home-next', N_('Coming up')],
  ['agents', 'home-agents', N_('Agents and resources')],
  ['health', 'home-health', N_('Runtime, security and providers')],
] as const;
type TabKey = (typeof SECTIONS)[number][0];
/** Strict allowlist: a Map, so `constructor`, `__proto__` and any unknown value fall back to the first tab. */
const TAB_KEYS = new Map<string, TabKey>(SECTIONS.map(([key]) => [key, key]));
const tabFromParam = (value: string | null): TabKey => (value !== null && TAB_KEYS.get(value)) || SECTIONS[0][0];

const FIGURE_LINK = 'after:absolute after:inset-0 after:rounded-md hover:text-text focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-primary';

/**
 * One figure of a summary strip. A figure that could not be read shows a dash, never zero. `to`: a
 * page of this project; `href`: an address outside it (the list of projects), loaded as a page.
 */
function Figure({ label, value, hint, tone = 'text-text', to, href }: { label: string; value: number | string | null; hint?: ReactNode; tone?: string; to?: string; href?: string }) {
  return (
    <div className="relative min-w-0 rounded-md px-3 py-2 has-[a:hover]:bg-surface-2">
      <dt className="text-[12.5px] text-muted">
        {/* The link covers the whole figure; its name stays the label. */}
        {to ? <Link to={to} className={FIGURE_LINK}>{label}</Link> : href ? <a href={href} className={FIGURE_LINK}>{label}</a> : label}
      </dt>
      <dd className={`mt-0.5 text-[22px] font-semibold leading-tight tabular-nums ${value === null ? 'text-faint' : tone}`}>{value ?? '-'}</dd>
      {hint && <dd className="mt-0.5 truncate text-[12.5px] text-faint">{hint}</dd>}
    </div>
  );
}

const STRIP = 'grid grid-cols-2 gap-1 rounded-[var(--radius-card)] border border-border bg-surface p-1 md:grid-cols-4 print:border-border-strong';
const LIST_ROW = 'flex items-start justify-between gap-3 py-2';

/** Work held back: blocked or failed runs, blocked tasks and tasks waiting for a human review. */
function WaitingList({ tasks, runs }: { tasks: Task[]; runs: WorkflowRun[] }) {
  const items = [
    ...runs.map((r) => ({ key: r.id, to: runHref(r.id), title: r.name, detail: r.blockers[0] ?? tr('Blocked'), status: r.status })),
    ...tasks.map((t) => ({ key: t.id, to: `/tasks?id=${encodeURIComponent(t.id)}`, title: t.title, detail: t.status === 'REVIEW' ? tr('Waiting for a human review') : (t.blockedReason ? runtimeText(t.blockedReason) : tr('Blocked')), status: t.status })),
  ];
  if (!items.length) return <Empty>{tr('Nothing is blocked and no task waits for a review.')}</Empty>;
  return (
    <ul aria-label={tr('Waiting on a person or blocked')} className="divide-y divide-border">
      {items.map((i) => (
        <li key={i.key} className={LIST_ROW}>
          <span className="min-w-0">
            <Link to={i.to} className="font-medium underline decoration-border-strong underline-offset-2 hover:decoration-primary">{i.title}</Link>
            <span className="block text-[13.5px] text-muted">{i.detail}</span>
          </span>
          <StatusBadge status={i.status} />
        </li>
      ))}
    </ul>
  );
}

/** Runtime facts, security counts and providers, formerly the Overview page's side column. */
function RuntimeHealth({ status, security, providers }: {
  status: ResourceState<RuntimeStatus>;
  security: ResourceState<SecurityReport>;
  providers: ResourceState<Provider[]>;
}) {
  const s = status.data;
  const report = security.data;
  return (
    <div className="grid gap-x-10 gap-y-6 text-[14.5px] md:grid-cols-2 2xl:grid-cols-3">
      <div>
        <h3 className="font-semibold">{tr('Runtime')}</h3>
        {status.status === 'loading' ? <Empty>{tr('Checking the runtime...')}</Empty> : !s ? <Empty>{tr('Runtime status could not be read.')}</Empty> : (
          <dl className="mt-1 divide-y divide-border">
            <div className={LIST_ROW}><dt className="text-muted">{tr('Availability')}</dt><dd><StatusBadge status={s.available ? 'AVAILABLE' : 'UNAVAILABLE'} /></dd></div>
            <div className={LIST_ROW}><dt className="text-muted">{tr('Version')}</dt><dd className="font-mono text-[13px]">{s.version}</dd></div>
            <div className={LIST_ROW}><dt className="text-muted">{tr('Storage')}</dt><dd className="font-mono text-[13px]">{s.storage}</dd></div>
            <div className={LIST_ROW}><dt className="text-muted">{tr('Live events')}</dt><dd><StatusBadge status={s.capabilities.events ? 'AVAILABLE' : 'UNAVAILABLE'} label={s.capabilities.events ? tr('Supported') : tr('Not supported')} /></dd></div>
            <div className={LIST_ROW}><dt className="text-muted">{tr('Web approvals')}</dt><dd><StatusBadge status={s.capabilities.approvalDecisions ? 'AVAILABLE' : 'NOT_CONFIGURED'} label={s.capabilities.approvalDecisions ? tr('Supported') : tr('CLI only')} /></dd></div>
          </dl>
        )}
        {s && s.warnings.length > 0 && (
          <ul aria-label={tr('Runtime warnings')} className="mt-2 space-y-1.5">
            {s.warnings.map((w) => <li key={w} className="flex gap-2 text-[13.5px] text-warning"><AlertTriangle aria-hidden className="mt-1 size-3.5 shrink-0" />{w}</li>)}
          </ul>
        )}
      </div>
      <div className="contents">
        <div>
          <h3 className="flex items-center justify-between gap-3 font-semibold">{tr('Security')} <Link to="/security" className={`text-[13.5px] font-normal ${ACTION_LINK} print:hidden`}>{tr('Security page')}</Link></h3>
          {security.status === 'loading' ? <Empty>{tr('Reading the security report...')}</Empty> : !report ? <Empty>{tr('The security report could not be read.')}</Empty> : (() => {
            const overall = aggregateVerification(report.capabilities.map((c) => c.status));
            const count = (st: string) => report.capabilities.filter((c) => c.status === st).length;
            return (
              <>
                <p className="mt-1 flex items-center justify-between gap-3"><span className="text-muted">{tr('Overall')}</span><StatusBadge status={overall} label={overall === 'UNKNOWN' ? tr('UNKNOWN: not fully verified') : overall} /></p>
                <dl aria-label={tr('Security checks by result')} className="mt-2 grid grid-cols-4 gap-2 text-center">
                  {(['PASS', 'FAIL', 'SKIP', 'UNKNOWN'] as const).map((st) => (
                    <div key={st} className="flex flex-col-reverse rounded-md bg-surface-2 py-1.5"><dt className="text-[11.5px] text-muted">{st}</dt><dd className="text-[15px] font-semibold tabular-nums">{count(st)}</dd></div>
                  ))}
                </dl>
              </>
            );
          })()}
        </div>
        <div>
          <h3 className="flex items-center justify-between gap-3 font-semibold">{tr('Providers')} <Link to="/providers" className={`text-[13.5px] font-normal ${ACTION_LINK} print:hidden`}>{tr('Providers page')}</Link></h3>
          {providers.status === 'loading' ? <Empty>{tr('Reading providers...')}</Empty> : !providers.data ? <Empty>{tr('Providers could not be read.')}</Empty>
            : providers.data.length === 0 ? <Empty>{tr('No provider is configured.')}</Empty> : (
            <ul aria-label={tr('Providers')} className="mt-1 divide-y divide-border">
              {providers.data.map((p) => (
                <li key={p.id} className={LIST_ROW}>
                  <span className="min-w-0">{p.name} <span className="text-[13px] text-muted">{p.kind === 'agent' ? tr('execution') : tr('model')}</span></span>
                  <StatusBadge status={p.availability} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** Shows the first items and a button for the rest, so long lists do not stretch the page on phones. */
function ShowMore<T>({ items, limit, more, children }: { items: T[]; limit: number; more: (hidden: number) => string; children: (shown: T[]) => ReactNode }) {
  const [all, setAll] = useState(false);
  const hidden = items.length - limit;
  return (
    <>
      {children(all || hidden <= 0 ? items : items.slice(0, limit))}
      {hidden > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} className={`text-[14px] ${ACTION_LINK} print:hidden`}>
          {all ? tr('Show fewer') : more(hidden)}
        </button>
      )}
    </>
  );
}

function Actions({ onCopy, copied, className = '' }: { onCopy: () => void; copied: boolean; className?: string }) {
  const btn = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] text-muted transition-colors hover:bg-surface-2 hover:text-text';
  return (
    <div className={`flex gap-1.5 print:hidden ${className}`}>
      <button type="button" onClick={onCopy} className={btn}>
        {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}{copied ? tr('Copied') : tr('Copy as text')}
      </button>
      <button type="button" onClick={() => window.print()} className={btn}><Printer aria-hidden className="size-3.5" />{tr('Print')}</button>
    </div>
  );
}

/**
 * WAI-ARIA tabs under the summary band: one tab in the Tab order (roving tabindex), Left and Right
 * move and activate, Home and End jump to the ends. The bar scrolls sideways on narrow screens.
 * Counts only say how long each section is.
 */
function HomeTabs({ active, onSelect, counts }: { active: TabKey; onSelect: (key: TabKey) => void; counts: Partial<Record<TabKey, number | null>> }) {
  const refs = useRef(new Map<TabKey, HTMLButtonElement>());
  const barRef = useRef<HTMLDivElement>(null);
  // Narrow screens: bring the active tab into the scrollable bar horizontally only (the page never scrolls).
  useEffect(() => {
    const bar = barRef.current, tab = refs.current.get(active);
    if (!bar || !tab || bar.scrollWidth <= bar.clientWidth) return;
    const left = tab.offsetLeft - bar.offsetLeft, right = left + tab.offsetWidth;
    if (left < bar.scrollLeft) bar.scrollLeft = left - 16;
    else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth + 16;
  }, [active]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = SECTIONS.findIndex(([key]) => key === active);
    const n = SECTIONS.length;
    const next = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    const key = SECTIONS[next][0];
    onSelect(key);
    refs.current.get(key)?.focus();
  };
  return (
    <div ref={barRef} className="relative -mx-1 overflow-x-auto px-1 [scrollbar-width:thin] print:hidden">
      <div role="tablist" aria-label={tr('Home sections')} className="flex min-w-max gap-x-1 border-b border-border text-[13.5px]">
        {SECTIONS.map(([key, id, title]) => {
          const selected = key === active;
          return (
            <button key={key} type="button" role="tab" id={`${id}-tab`} aria-selected={selected} aria-controls={`${id}-panel`} tabIndex={selected ? 0 : -1}
              ref={(el) => { if (el) refs.current.set(key, el); else refs.current.delete(key); }}
              onClick={() => onSelect(key)} onKeyDown={onKeyDown}
              className={`-mb-px flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 hover:border-primary hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${selected ? 'border-primary font-medium text-text' : 'border-transparent text-muted'}`}>
              {tr(title)}{counts[key] ? <span className="tabular-nums text-faint">{counts[key]}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Home: one page for "what needs you and where things stand", merging the former Brief, Console and
 * Overview pages. A summary band, then one tab per section, ordered by urgency (the active tab lives in
 * `?tab=`; print and "Copy as text" always cover every section): what needs a person now (decision queue,
 * safety, blocked work), where projects stand, what changed, what comes next, agents and resources,
 * then runtime health. Read only. A part that cannot be read is said in its section; the whole page
 * is replaced by an error only when nothing at all could be read.
 */
export function HomePage() {
  // Complete pending approvals (GET /attention), so the Brief never misses one because of paging.
  const approvals = useResource(selectors.attention);
  const projects = useResource(selectors.projects);
  const { workspaces } = useRuntime();
  const runs = useResource(selectors.workflows);
  const security = useResource(selectors.security);
  const activity = useResource(selectors.activity);
  const agents = useResource(selectors.agents);
  const providers = useResource(selectors.providers);
  const tasks = useResource(selectors.tasks);
  const status = useResource(selectors.status);
  const lastVisit = useLastVisit();
  const [copied, setCopied] = useState(false);
  const [announce, setAnnounce] = useState('');
  const core = [approvals, projects, runs, security];
  const loading = core.some((s) => s.status === 'loading');
  const [params, setParams] = useSearchParams();
  const tab = tabFromParam(params.get('tab'));
  const select = (key: TabKey) => setParams((prev) => { const p = new URLSearchParams(prev); p.set('tab', key); return p; }, { replace: true });
  const articleRef = useRef<HTMLElement>(null);

  if (core.every((s) => s.status === 'error')) return <ErrorState error={core[0].error} onRetry={() => core.forEach((s) => s.reload())} />;
  if (loading) return <Loading label={tr('Preparing the home page')} />;

  const m = buildBrief({
    approvals: approvals.data?.pendingApprovals, pendingTotal: approvals.data?.pendingTotal, projects: projects.data, runs: runs.data, security: security.data,
    events: activity.status === 'success' ? activity.data : undefined,
    agents: agents.data, providers: providers.data, lastVisit,
  });
  const partial = core.some((s) => s.status === 'error');
  // Other work waiting for a person (GET /attention "work") and the retries KELVYRON scheduled.
  const workItems = approvals.data?.work ?? [];
  const needsWork = workItems.filter((w) => w.needsYou);
  const retries = workItems.filter((w) => !w.needsYou);
  const needsWorkTotal = Math.max(approvals.data?.needsYouTotal ?? 0, needsWork.length);
  // Decision figures (formerly the Console): the complete attention summary, highest risk first.
  const pending = [...(m.pending ?? [])].sort(decisionOrder);
  const high = pending.filter((a) => isHighRisk(a.class)).length;
  const soonest = pending.map((a) => a.expiresAt).filter((x): x is string => !!x).sort()[0] ?? null;
  const taskList = tasks.data ?? [];
  const taskById = new Map(taskList.map((t) => [t.id, t]));
  const waitingTasks = taskList.filter((t) => t.status === 'BLOCKED' || t.status === 'REVIEW');
  const heldRuns = (runs.data ?? []).filter((r) => r.status === 'BLOCKED' || r.status === 'FAILED');
  const unverified = security.data?.capabilities.filter((c) => c.status === 'FAIL' || c.status === 'UNKNOWN') ?? [];
  const allRuns = runs.data ?? [];
  const inProgress = allRuns.filter((r) => !['COMPLETED', 'CANCELLED'].includes(r.status)).length;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(briefToText(m, dateTime(new Date().toISOString())));
      setCopied(true); setAnnounce(tr('Summary copied to the clipboard.'));
      window.setTimeout(() => setCopied(false), 2000);
    } catch { setAnnounce(tr('The clipboard refused the copy.')); }
  };

  return (
    <div>
      <article ref={articleRef} className="text-[15.5px] leading-[1.7] text-text print:text-[11pt]">
        <header data-testid="home-band" className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between lg:gap-10">
          <div className="min-w-0 max-w-[72rem]">
        <p className="text-[13px] text-muted">{tr('A plain-language reading of what the runtime reports. Nothing here changes anything.')}</p>
        <p data-testid="home-summary" className="mt-3 text-[20px] leading-[1.5] tracking-[-0.005em] text-text lg:text-[22px]">{m.summary}</p>
        {partial && (
          <p role="note" className="mt-2 flex flex-wrap items-center gap-2 text-[13.5px] text-muted print:hidden">
            {tr('Part of the runtime could not be read, so some sections are incomplete.')}
            <button type="button" onClick={() => core.forEach((s) => s.status === 'error' && s.reload())} className={`text-[13.5px] ${ACTION_LINK}`}>{tr('Retry')}</button>
          </p>
        )}
        <p className="hidden text-[10pt] text-muted print:block">{tr('Printed {date}.', { date: dateTime(new Date().toISOString()) })}</p>
          </div>
          <Actions onCopy={copy} copied={copied} className="shrink-0 lg:pt-1" />
        </header>
        <div className="mt-6">
          <HomeTabs active={tab} onSelect={select} counts={{ needs: m.needCount + needsWorkTotal, projects: m.projects?.length ?? null, changes: m.changes?.length ?? null }} />
        </div>

        <div data-testid="home-panels" className="mt-6 print:block">

        <Section id="home-decisions" title={tr('Needs you now')} active={tab === 'needs'} lede={m.needCount ? tr('Highest risk first. Decisions are made on the Approvals page.') : undefined}>
          <dl aria-label={tr('Decision summary')} className={STRIP}>
            <Figure label={tr('Decide now')} value={m.pending ? m.pendingTotal : null} hint={tr('pending approvals')} tone={m.pendingTotal ? 'text-warning' : 'text-text'} />
            <Figure label={tr('High risk')} value={m.pending ? high : null} hint={tr('destructive or external')} tone={high ? 'text-danger' : 'text-text'} />
            <Figure label={tr('Soonest expiry')} value={soonest ? relativeTime(soonest).replace(/^in /, '') : m.pending ? tr('none') : null} hint={soonest ? dateTime(soonest) : tr('no deadline')} />
            <Figure label={tr('Blocked work')} value={tasks.status === 'success' && runs.status === 'success' ? waitingTasks.length + heldRuns.length : null} hint={tr('tasks and runs')} />
          </dl>
          <div className="grid gap-x-10 gap-y-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="min-w-0 space-y-4">
          {!m.pending && <Empty>{tr('Requests waiting for a decision could not be read. Check the Approvals page.')}</Empty>}
          {m.pending && m.needCount === 0 && needsWorkTotal === 0 ? <Empty>{tr('Nothing needs you right now. New requests will appear here first.')}</Empty> : m.needCount > 0 && (
            <ol aria-label={tr('Requests waiting for a decision')} className="space-y-5">
              {pending.map((a) => <DecisionItem key={a.id} a={a} task={a.taskId ? taskById.get(a.taskId) : undefined} />)}
              {m.pending && m.pendingTotal > m.pending.length && (
                <li role="note" className="text-[14.5px] text-warning">
                  {tr('{n} more requests are waiting than this page can list.', { n: m.pendingTotal - m.pending.length })} <Link to="/approvals" className={ACTION_LINK}>{tr('Open the Approvals page')}</Link>
                </li>
              )}
              {m.failing.length > 0 && (
                <NeedItem edge="border-danger">
                  <p>
                    <strong className="font-semibold">{tr('Safety:')}</strong> {trn(m.failing.length, 'one check failed', '{n} checks failed')} ({m.failing.map((c) => c.name).join(', ')}).
                    {' '}{trn(m.failing.length, 'The runtime blocks what depends on it.', 'The runtime blocks what depends on them.')}
                  </p>
                  <p className="mt-0.5 text-[14.5px] print:hidden"><Link to="/security" className={ACTION_LINK}>{tr('See the Security page')}<span className="sr-only"> {tr('for the failed safety check')}</span></Link></p>
                </NeedItem>
              )}
            </ol>
          )}
          {needsWork.length > 0 && (
            <div data-testid="home-work">
              <h3 className="font-semibold">{tr('Other work waiting for you')}</h3>
              <WorkItemList items={needsWork} label={tr('Other work waiting for you')} actions />
              {needsWorkTotal > needsWork.length && <p role="note" className="mt-2 text-[14px] text-warning">{tr('{n} more items wait than this page lists. Run', { n: needsWorkTotal - needsWork.length })} <code className="font-mono text-[0.9em]">kelvyron attention</code> {tr('for all of them.')}</p>}
            </div>
          )}
          {retries.length > 0 && (
            <div data-testid="home-retries">
              <h3 className="font-semibold">{tr('Retried by itself')}</h3>
              <p className="text-[14px] text-muted">{tr('Passing provider errors. Nothing to do unless it fails again.')}</p>
              <WorkItemList items={retries} label={tr('Retries scheduled by KELVYRON')} />
            </div>
          )}
          </div>
          <div className="min-w-0 space-y-4">
          {!m.securityRead && <p className="text-[14px] text-muted">{tr('Safety checks could not be read.')}</p>}
          {unverified.length > 0 && (
            <div>
              <h3 className="font-semibold">{tr('Not verified')}</h3>
              <ul aria-label={tr('Capabilities not verified')} className="divide-y divide-border">
                {unverified.map((c) => (
                  <li key={c.id} className={LIST_ROW}>
                    <span className="min-w-0">{c.name}<span className="block text-[13.5px] text-muted">{c.detail}</span></span>
                    <StatusBadge status={c.status} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="font-semibold">{tr('Waiting on a person or blocked')}</h3>
            {tasks.status === 'loading' ? <Empty>{tr('Reading tasks...')}</Empty>
              : tasks.status === 'error' ? <Empty>{tr('Tasks could not be read, so blocked work is not listed.')}</Empty>
              : <WaitingList tasks={waitingTasks} runs={heldRuns} />}
          </div>
          </div>
          </div>
        </Section>

        <Section id="home-projects" active={tab === 'projects'} title={tr('Where projects stand')}>
          {!m.projects ? <Empty>{tr('Projects could not be read.')}</Empty>
            : m.projects.length === 0 ? <Empty>{tr('No project is registered yet. Projects appear here once the runtime knows about them.')}</Empty> : (
            <>
              {runs.status === 'error' && <Empty>{tr('Workflow progress could not be read, so the state of each project is unknown.')}</Empty>}
              {m.running.length > 0 && (
                <ul className="grid gap-x-10 gap-y-5 lg:grid-cols-2 2xl:grid-cols-3">
                  {m.running.map(({ p, run }) => (
                    <li key={p.id} className="break-inside-avoid">
                      <div className="flex items-center justify-between gap-4">
                        <h3 className="font-semibold">{p.name}</h3>
                        <StepCue run={run} />
                      </div>
                      <p><Link to={runHref(run.id)} className="underline decoration-border-strong underline-offset-2 hover:decoration-primary">{runSentence(run)}</Link></p>
                      {p.objective && <p className="text-[14px] text-muted">{tr('Goal: {objective}.', { objective: p.objective })}</p>}
                    </li>
                  ))}
                </ul>
              )}
              {runs.status === 'success' && (
                <p className="text-[14px] text-muted">
                  {tr('{inProgress} of {total} workflow runs in progress, {completed} completed.', { inProgress, total: allRuns.length, completed: allRuns.filter((r) => r.status === 'COMPLETED').length })}{' '}
                  <span className="print:hidden"><Link to="/workflows" className={ACTION_LINK}>{tr('All workflow runs')}</Link>{workspaces && <>{' '}{tr('or')}{' '}<a href="/" className={ACTION_LINK}>{tr('all projects')}</a></>}</span>
                </p>
              )}
              {m.idle.length > 0 && (
                <p className="text-[14.5px] text-muted">
                  {tr('Nothing running in')} {m.idle.map((p, i) => <span key={p.id}>{i > 0 && (i === m.idle.length - 1 ? ' ' + tr('and') + ' ' : ', ')}<span className="text-text">{p.name}</span></span>)}.
                </p>
              )}
            </>
          )}
        </Section>

        <Section id="home-changes" title={tr('What changed')} active={tab === 'changes'}
          lede={lastVisit ? tr('Since you last opened this page, {when}.', { when: relativeTime(new Date(lastVisit).toISOString()) }) : tr('This is your first visit in this browser, so this covers the last 24 hours.')}>
          {activity.status === 'loading' ? <Empty>{tr('Reading recent activity...')}</Empty>
            : !m.changes ? <Empty>{tr('Recent activity could not be read, so changes are not listed.')}</Empty>
            : m.changes.length === 0 ? <Empty>{tr('Nothing has changed since then: no decision was made, no task finished and no workflow moved.')}</Empty>
            : <ShowMore items={m.changes} limit={4} more={(n) => trn(n, 'Show {n} more change', 'Show {n} more changes')}>{(shown) => <EventList events={shown} label={tr('Changes since your last visit')} />}</ShowMore>}
          <p className="text-[14px] print:hidden"><Link to="/activity" className={ACTION_LINK}>{tr('See the full activity timeline')}</Link></p>
        </Section>

        <Section id="home-next" active={tab === 'next'} title={tr('Coming up')}>
          {runs.status === 'error' ? <Empty>{tr('Workflows could not be read, so next steps are unknown.')}</Empty>
            : m.upcoming.length === 0 ? <Empty>{tr('No next step is planned in the running workflows.')}</Empty> : (
            <ul aria-label={tr('Next steps')} className="grid gap-x-10 gap-y-4 lg:grid-cols-2 2xl:grid-cols-3">
              {m.upcoming.map(({ p, run, next }) => (
                <li key={run.id}>
                  <h3 className="font-semibold">{p.name}</h3>
                  <ul className="mt-0.5 space-y-0.5">
                    {next.map((n) => <li key={n} className={n.includes('human decision') ? 'font-medium text-warning' : ''}>{n}</li>)}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section id="home-agents" active={tab === 'agents'} title={tr('Agents and resources')}>
          <dl aria-label={tr('Work in numbers')} className={STRIP}>
            <Figure href={workspaces ? '/' : undefined} label={tr('Projects')} value={projects.data?.length ?? null} hint={projects.data ? tr('{n} active', { n: projects.data.filter((p) => p.status === 'ACTIVE').length }) : undefined} />
            <Figure to="/agents" label={tr('Active agents')} value={agents.data ? agents.data.filter((a) => a.status === 'ACTIVE').length : null} hint={agents.data ? tr('of {n} defined', { n: agents.data.length }) : undefined} />
            <Figure to="/tasks?status=RUNNING" label={tr('Running tasks')} value={tasks.data ? taskList.filter((t) => t.status === 'RUNNING').length : null}
              hint={tasks.data ? (taskList.some((t) => t.status === 'BLOCKED') ? tr('{n} blocked', { n: taskList.filter((t) => t.status === 'BLOCKED').length }) : tr('none blocked')) : undefined} />
            <Figure to="/workflows" label={tr('Workflow runs')} value={runs.data ? inProgress : null} hint={tr('in progress')} />
          </dl>
          <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          <div className="min-w-0">{!m.resources
            ? <Empty>{tr('Agent and provider information is not available right now.')}</Empty>
            : <p>{m.resources} <span className="text-muted">{tr('The runtime does not report cost or budget, so spending is not shown here.')}</span></p>}</div>
          <div className="min-w-0">{activity.status === 'error' ? <Empty>{tr('Agent activity could not be read.')}</Empty>
            : !m.agentEvents || m.agentEvents.length === 0 ? <Empty>{tr('No agent has started, finished or failed anything recently.')}</Empty>
            : <EventList events={m.agentEvents} label={tr('Recent agent activity')} />}</div>
          </div>
        </Section>

        <Section id="home-health" title={tr('Runtime, security and providers')} active={tab === 'health'}>
          <RuntimeHealth status={status} security={security} providers={providers} />
          <p className="text-[13px] text-muted">{tr('The CLI remains the primary control interface.')} <Link to="/settings" className={ACTION_LINK}>{tr('About this interface')}</Link></p>
        </Section>

        </div>
      </article>
      <p role="status" aria-live="polite" className="sr-only">{announce}</p>
    </div>
  );
}
