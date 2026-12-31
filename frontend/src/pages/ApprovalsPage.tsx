// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { APPROVAL_CLASSES, APPROVAL_STATUSES, type Approval, type ApprovalClass, type ApprovalStatus } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { pagedSelectors, usePaged } from '../hooks/usePaged';
import { PageFooter, SearchScope } from '../components/shared/Paging';
import { useSelection } from '../hooks/useSelection';
import { Card, Field, Mono, SectionLabel } from '../components/shared/Card';
import { DataTable, type Column } from '../components/shared/DataTable';
import { DetailPanel } from '../components/shared/DetailPanel';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { ApprovalDecision } from '../components/approvals/ApprovalDecision';
import { ApprovalSubjectView } from '../components/approvals/ApprovalSubject';
import { BatchApprove } from '../components/approvals/BatchApprove';
import { ApprovalCard, CLASS_HELP, IntegrityWarning, RiskTag, expiryOf, isHighRisk } from '../components/approvals/ApprovalCard';
import { ApproverIdentityNotice } from '../components/security/ApproverIdentityNotice';
import { useAuthState } from '../hooks/useAuthState';
import { dateTime, humanize, matches, relativeTime } from '../utils/format';
import { decisionOrder } from '../utils/brief';
import { tr } from '../i18n';

// A function: the headers are translated when the page renders, in the language of the moment.
const approvalColumns = (): Column<Approval>[] => [
  { key: 'action', header: tr('Action'), sortValue: (a) => a.action, render: (a) => (<div><p className="font-mono text-[12.5px] font-medium">{a.action}</p><p className="max-w-xs truncate font-mono text-[11.5px] text-faint">{a.target}</p></div>) },
  { key: 'class', header: tr('Class'), sortValue: (a) => APPROVAL_CLASSES.indexOf(a.class), render: (a) => <RiskTag cls={a.class} /> },
  { key: 'status', header: tr('Status'), sortValue: (a) => a.status, render: (a) => <StatusBadge status={a.status} /> },
  { key: 'by', header: tr('Requested by'), sortValue: (a) => a.requestedBy, render: (a) => <span className="text-muted">{a.requestedBy}</span>, hideOnMobile: true },
  { key: 'at', header: tr('Requested'), sortValue: (a) => a.requestedAt, render: (a) => <span className="text-muted">{relativeTime(a.requestedAt)}</span>, hideOnMobile: true },
];

export function ApprovalsPage() {
  // Pending: the complete attention summary. History: paged, status filtered on the server.
  const approvals = useResource(selectors.attention);
  const [selected, select] = useSelection();
  const [query, setQuery] = useState('');
  const [cls, setCls] = useState<ApprovalClass | 'ALL'>('ALL');
  const [status, setStatus] = useState<ApprovalStatus | 'ALL'>('ALL');
  const [batchDone, setBatchDone] = useState<string | null>(null);
  const decided = useMemo(() => (status === 'ALL' ? APPROVAL_STATUSES.filter((s) => s !== 'PENDING') : [status]), [status]);
  const paged = usePaged(pagedSelectors.approvals, { status: decided });
  const pending = approvals.data?.pendingApprovals ?? [];
  const pendingTotal = approvals.data?.pendingTotal ?? 0;
  const filtering = !!query || cls !== 'ALL';
  const history = useMemo(() => paged.items.filter((a) => a.status !== 'PENDING' && (cls === 'ALL' || a.class === cls)
    && matches(query, a.action, a.target, a.requestedBy, a.environment, a.id)), [paged.items, cls, query]);
  const current = pending.find((a) => a.id === selected) ?? paged.items.find((a) => a.id === selected) ?? null;
  const auth = useAuthState();

  return (
    <>
      <ApproverIdentityNotice auth={auth.data} what={tr('web approval decisions')} />
      <PageIntro>{tr('Operations that need a human decision. Approvals are signed and bound to task, target and action by the runtime approval broker. This interface never changes an approval locally.')}</PageIntro>
      <section aria-labelledby="pending-heading" className="mb-6">
        <h2 id="pending-heading" className="mb-3 flex items-center gap-2 text-[14px] font-semibold">
          {tr('Pending')} <span className="rounded-full bg-surface-3 px-2 text-xs font-medium tabular-nums text-muted">{approvals.status === 'success' ? pendingTotal : '...'}</span>
        </h2>
        {pending.length > 1 && <BatchApprove pending={[...pending].sort(decisionOrder)} onDecided={(m) => { setBatchDone(m); approvals.reload(); paged.reload(); }} />}
        {batchDone && <p role="status" data-testid="batch-done" className="mb-3 text-[13px] text-success">{batchDone}</p>}
        <Resource state={approvals} label={tr('Loading approvals')}>
          {() => pending.length === 0 ? <Card><EmptyState title={tr('No pending approvals')}>{tr('Requests appear here when an agent needs a human decision.')}</EmptyState></Card> : (
            <ul aria-label={tr('Pending approvals, highest risk and soonest expiry first')} className="divide-y divide-border overflow-hidden rounded-[var(--radius-card)] border border-border bg-surface">
              {[...pending].sort(decisionOrder).map((a) => (
                <li key={a.id}><ApprovalCard approval={a} selected={selected === a.id} onOpen={() => select(a.id)} /></li>
              ))}
            </ul>
          )}
        </Resource>
        {approvals.data?.truncated && <p role="note" className="mt-2 text-xs text-warning">{tr('Showing {shown} of {total} pending approvals: the runtime caps this list. Use', { shown: pending.length, total: pendingTotal })} <Mono>kelvyron approval list</Mono> {tr('for all of them.')}</p>}
      </section>
      <Card title={tr('History')} bodyClassName="">
        <Toolbar>
          <SearchInput value={query} onChange={setQuery} label={tr('Search approval history')} />
          <SelectFilter label={tr('Class')} value={cls} onChange={setCls} options={APPROVAL_CLASSES.map((c) => ({ value: c, label: tr(humanize(c)) }))} />
          <SelectFilter label={tr('Status')} value={status} onChange={setStatus} options={APPROVAL_STATUSES.filter((s) => s !== 'PENDING').map((s) => ({ value: s, label: tr(humanize(s)) }))} />
        </Toolbar>
        <SearchScope paged={paged} noun={tr('decided approvals')} active={filtering} />
        <Resource state={paged} label={tr('Loading history')}>
          {() => history.length === 0 ? <EmptyState title={tr('No loaded approval in history matches')} /> : (
            <DataTable caption={tr('Approval history')} rows={history} columns={approvalColumns()} rowKey={(a) => a.id} onRowClick={(a) => select(a.id)} selectedKey={selected} initialSort={{ key: 'at', dir: 'desc' }} />
          )}
        </Resource>
        <PageFooter paged={paged} noun={tr('decided approvals')} shown={filtering ? history.length : undefined} />
      </Card>
      {current && (
        <DetailPanel wide={current.subject?.kind === 'gate'} title={<span className="font-mono text-[14px]">{current.action}</span>} subtitle={<span className="font-mono">{current.id}</span>} onClose={() => select(null)}>
          {current.integrity === 'TAMPERED' && <IntegrityWarning className="" />}
          <div className={`relative overflow-hidden rounded-lg border p-3.5 pl-4 ${current.class === 'DESTRUCTIVE' ? 'border-danger/35 bg-danger/[0.06]' : isHighRisk(current.class) ? 'border-warning/35 bg-warning/[0.06]' : 'border-border bg-surface-2'}`}>
            <div className="flex items-center justify-between gap-2"><RiskTag cls={current.class} size="md" /><StatusBadge status={current.status} /></div>
            <p className="mt-2 text-[13px]"><strong>{tr(humanize(current.class))}:</strong> {tr(CLASS_HELP[current.class])}</p>
            <p className="mt-2 text-[13px]"><span className="text-faint">{tr('Why:')} </span>{current.context ?? tr('No context provided by the requester.')}</p>
            <p className="mt-1.5 text-xs text-muted">
              {tr('Asked by {by} {when}', { by: current.requestedBy, when: relativeTime(current.requestedAt) })}
              {current.status === 'PENDING' && <> · <span className={expiryOf(current.expiresAt).urgent ? 'font-medium text-danger' : ''}>{expiryOf(current.expiresAt).text}</span></>}
              {current.taskId && <> · {tr('task')} <Link to={`/tasks?id=${encodeURIComponent(current.taskId)}`} className="font-mono text-primary hover:underline">{current.taskId}</Link></>}
            </p>
          </div>
          <ApprovalSubjectView subject={current.subject} />
          <div>
            <SectionLabel>{tr('Exact request')}</SectionLabel>
            <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 rounded-lg border border-border bg-surface-2 p-3.5 text-[13px]">
              <dt className="text-faint">{tr('Action')}</dt><dd className="min-w-0 font-mono text-[12.5px] font-semibold">{current.action}</dd>
              <dt className="text-faint">{tr('Target')}</dt><dd className="min-w-0 break-all font-mono text-[12.5px]">{current.target}</dd>
              <dt className="text-faint">{tr('Scope')}</dt><dd className="min-w-0">{current.scope || tr('not specified')}</dd>
              <dt className="text-faint">{tr('Environment')}</dt><dd className="min-w-0 font-mono text-[12.5px]">{current.environment}</dd>
            </dl>
          </div>
          {(current.status === 'PENDING' || current.status === 'APPROVED') && <ApprovalDecision key={`${current.id}:${current.status}`} approval={current} onDecided={() => { approvals.reload(); paged.reload(); }} />}
          <div>
            <SectionLabel>{tr('Record')}</SectionLabel>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Field label={tr('Requested by')}>{current.requestedBy}</Field>
              <Field label={tr('Requested at')}><span className="tabular-nums">{dateTime(current.requestedAt)}</span></Field>
              <Field label={tr('Expires')}><span className="tabular-nums">{current.expiresAt ? `${dateTime(current.expiresAt)} (${relativeTime(current.expiresAt)})` : tr('no expiry')}</span></Field>
              <Field label={tr('Task')}>{current.taskId ? <Link to={`/tasks?id=${encodeURIComponent(current.taskId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{current.taskId}</Link> : tr('none')}</Field>
              <Field label={tr('Audit reference')}>{current.auditRef ? <Mono>{current.auditRef}</Mono> : tr('none')}</Field>
              <Field label={tr('Decided by')}>{current.decidedByAgents ? `${tr('The agents')}${current.decidedBy ? `, ${tr("on {name}'s mandate", { name: current.decidedBy })}` : ''}` : current.decidedBy ?? (current.status === 'PENDING' ? tr('pending') : tr('unknown'))}</Field>
              <Field label={tr('Record integrity')}><span data-integrity={current.integrity} className={current.integrity === 'TAMPERED' ? 'font-semibold text-danger' : undefined}>{current.integrity === 'VALID' ? tr('Signature verified') : current.integrity === 'TAMPERED' ? tr('Tampered: do not grant') : tr('Not verified')}</span></Field>
            </dl>
          </div>
        </DetailPanel>
      )}
    </>
  );
}
