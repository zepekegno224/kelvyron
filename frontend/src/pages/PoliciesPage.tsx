// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useMemo, useState } from 'react';
import { APPROVAL_CLASSES, type ApprovalClass, type PolicySet } from '../types/domain';
import { selectors, useResource } from '../hooks/useResource';
import { Card } from '../components/shared/Card';
import { SearchInput, SelectFilter, Toolbar } from '../components/shared/Filters';
import { Resource } from '../components/shared/Resource';
import { EmptyState } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { RiskTag } from '../components/approvals/ApprovalCard';
import { humanize, matches } from '../utils/format';
import { tr, trn } from '../i18n';

function Rules({ p }: { p: PolicySet }) {
  const [cls, setCls] = useState<ApprovalClass | 'ALL'>('ALL');
  const [query, setQuery] = useState('');
  const ops = useMemo(() => p.operations.filter((o) => (cls === 'ALL' || o.class === cls) && matches(query, o.action)), [p.operations, cls, query]);
  return (
    <div className="space-y-5">
      <Card title={tr('Risk classes')} bodyClassName="">
        <ul className="divide-y divide-border" data-testid="policy-classes">
          {p.classes.map((c) => (
            <li key={c.class} className="flex flex-wrap items-start gap-3 px-4 py-3" data-class={c.class}>
              <span className="w-28 shrink-0"><RiskTag cls={c.class} /></span>
              <p className="min-w-0 flex-[1_1_16rem] text-[13px] text-text">{c.description}</p>
              <span className="text-xs text-muted">{c.requiresApproval ? tr('Needs approval') : tr('No approval')} · {trn(c.operations, '{n} operation', '{n} operations')}</span>
            </li>
          ))}
        </ul>
        <div className="space-y-1 border-t border-border px-4 py-3 text-[13px] text-muted" data-testid="policy-rules">
          <p>{tr('Any operation not listed is treated as')} <strong className="font-semibold text-text">{tr(humanize(p.unknownClass))}</strong>{tr(": it needs a person's approval.")}</p>
          <p>{tr('{classes} operations can never be pre-authorized: each one is approved on its own.', { classes: p.neverPreauthorizable.map(humanize).join(', ') })}</p>
          <p>{p.preAuthorized.length ? <>{tr('Pre-authorized for every task:')} {p.preAuthorized.map((a) => <code key={a} className="mr-1.5 font-mono text-xs text-text">{a}</code>)}</> : tr('Nothing is pre-authorized: every operation that needs approval asks for it.')}</p>
        </div>
      </Card>
      <Card title={tr('Operations')} bodyClassName="">
        <Toolbar>
          <SelectFilter label={tr('Class')} value={cls} onChange={setCls} options={APPROVAL_CLASSES.map((c) => ({ value: c, label: tr(humanize(c)) }))} />
          <SearchInput value={query} onChange={setQuery} label={tr('Search operations')} />
        </Toolbar>
        {ops.length === 0 ? <EmptyState title={tr('No operation matches these filters')} /> : (
          <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]" data-testid="policy-operations">
            <caption className="sr-only">{tr('Operations and the approval they need')}</caption>
            <thead className="text-xs text-faint"><tr><th scope="col" className="px-4 py-2 font-medium">{tr('Operation')}</th><th scope="col" className="px-4 py-2 font-medium">{tr('Class')}</th><th scope="col" className="px-4 py-2 font-medium">{tr('Approval')}</th></tr></thead>
            <tbody className="divide-y divide-border">
              {ops.map((o) => (
                <tr key={o.action} data-action={o.action}>
                  <td className="px-4 py-2 font-mono text-[12.5px] [overflow-wrap:anywhere]">{o.action}</td>
                  <td className="px-4 py-2"><RiskTag cls={o.class} /></td>
                  <td className="px-4 py-2 text-muted">{o.preAuthorized ? tr('Pre-authorized') : o.requiresApproval ? tr('Needs a person') : tr('Not needed')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </Card>
    </div>
  );
}

export function PoliciesPage() {
  const policies = useResource(selectors.policies);
  return (
    <>
      <PageIntro>
        {tr('The rules the Execution Guard applies before anything runs: each operation has a risk class, and the class decides whether a person must approve it. Read only.')}{' '}
        {tr('The same table is printed by')} <code className="font-mono text-xs">kelvyron policy list</code>.
      </PageIntro>
      <Resource state={policies} label={tr('Loading the rules')}>{(p) => <Rules p={p} />}</Resource>
    </>
  );
}
