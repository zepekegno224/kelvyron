// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import type { ApprovalSubject } from '../../types/domain';
import { Mono, SectionLabel } from '../shared/Card';
import { humanize } from '../../utils/format';

/**
 * What an approval lets happen, read by the runtime from the task or run it targets (not from the
 * request): for an agent run, the task's objective, agent, planned provider, whether it can change
 * files, the files and the criteria; for a mandate, the run, its objective and budget and what the
 * agents may and may not do.
 */
export function ApprovalSubjectView({ subject }: { subject: ApprovalSubject | null | undefined }) {
  if (!subject) return null;
  const rows: [string, React.ReactNode][] = [];
  if (subject.kind === 'task') {
    rows.push(['Task', <Link key="t" to={`/tasks?id=${encodeURIComponent(subject.id)}`} className="text-primary hover:underline">{subject.title ?? subject.id}</Link>]);
    if (subject.objective) rows.push(['Objective', <span key="o" className="whitespace-pre-wrap">{subject.objective}</span>]);
    if (subject.type) rows.push(['Type', humanize(subject.type)]);
    if (subject.agent || subject.plannedProvider) rows.push(['Agent', `${subject.agent ?? 'any'}${subject.plannedProvider ? ` on ${subject.plannedProvider} (as configured)` : ''}`]);
    if (subject.readOnly !== null) rows.push(['Files', subject.readOnly ? 'Read-only: it cannot change any file' : 'It can change files of the project (in its sandbox)']);
    if (subject.files.length) rows.push(['In scope', <ul key="f" className="space-y-0.5">{subject.files.map((f) => <li key={f}><Mono>{f}</Mono></li>)}</ul>]);
    if (subject.deliverable) rows.push(['Deliverable', subject.deliverable]);
    if (subject.acceptanceCriteria.length) rows.push(['Done when', <ul key="c" className="list-disc space-y-0.5 pl-4">{subject.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul>]);
    if (subject.runId) rows.push(['Run', <Link key="r" to={`/workflows/${encodeURIComponent(subject.runId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{subject.runId}</Link>]);
  } else {
    rows.push(['Run', <Link key="r" to={`/workflows/${encodeURIComponent(subject.id)}`} className="font-mono text-[12.5px] text-primary hover:underline">{subject.id}</Link>]);
    if (subject.workflowId) rows.push(['Workflow', <Mono key="w">{subject.workflowId}</Mono>]);
    if (subject.objective) rows.push(['Objective', <span key="o" className="whitespace-pre-wrap">{subject.objective}</span>]);
    if (subject.tasks !== null) rows.push(['Tasks', String(subject.tasks)]);
    if (subject.budgetUsd !== null) rows.push(['Budget', `$${subject.budgetUsd}`]);
    if (subject.mandateScope) rows.push(['The agents', <span key="s">{subject.mandateScope}</span>]);
  }
  return (
    <div data-testid="approval-subject">
      <SectionLabel>What you approve</SectionLabel>
      {subject.missing ? (
        <p className="rounded-lg border border-border bg-surface-2 p-3.5 text-[13px] text-muted">The {subject.kind} <Mono>{subject.id}</Mono> is no longer in this project.</p>
      ) : (
        <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 rounded-lg border border-border bg-surface-2 p-3.5 text-[13px]">
          {rows.map(([label, value]) => [<dt key={`${label}-t`} className="text-faint">{label}</dt>, <dd key={`${label}-d`} className="min-w-0 break-words">{value}</dd>])}
        </dl>
      )}
    </div>
  );
}
