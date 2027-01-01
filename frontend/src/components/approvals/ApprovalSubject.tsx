// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen } from 'lucide-react';
import type { ApprovalSubject, GateReviewedTask } from '../../types/domain';
import { DeliverableReader } from '../shared/DeliverableReader';
import { Mono, SectionLabel } from '../shared/Card';
import { humanize } from '../../utils/format';
import { taskKind } from '../../utils/status';
import { tr } from '../../i18n';

/**
 * What an approval lets happen, read by the runtime from the task or run it targets (not from the
 * request): for an agent run, the task's objective, agent, planned provider, whether it can change
 * files, the files and the criteria; for a mandate, the run, its objective and budget and what the
 * agents may and may not do; for a decision gate, what it decides, the work it validates (each task
 * since the previous gate, its result summary and its deliverables, readable here) and what starts
 * once it is approved.
 */
export function ApprovalSubjectView({ subject }: { subject: ApprovalSubject | null | undefined }) {
  if (!subject) return null;
  const rows: [string, React.ReactNode][] = [];
  if (subject.kind === 'task') {
    rows.push([tr('Task'), <Link key="t" to={`/tasks?id=${encodeURIComponent(subject.id)}`} className="text-primary hover:underline">{subject.title ?? subject.id}</Link>]);
    if (subject.objective) rows.push([tr('Objective'), <span key="o" className="whitespace-pre-wrap">{subject.objective}</span>]);
    if (subject.type) rows.push([tr('Type'), taskKind(subject.type)]);
    if (subject.agent || subject.plannedProvider) rows.push([tr('Agent'), subject.plannedProvider ? tr('{agent} on {provider} (as configured)', { agent: subject.agent ?? tr('any'), provider: subject.plannedProvider }) : subject.agent ?? tr('any')]);
    if (subject.readOnly !== null) rows.push([tr('Files'), subject.readOnly ? tr('Read-only: it cannot change any file') : tr('It can change files of the project (in its sandbox)')]);
    if (subject.files.length) rows.push([tr('In scope'), <ul key="f" className="space-y-0.5">{subject.files.map((f) => <li key={f}><Mono>{f}</Mono></li>)}</ul>]);
    if (subject.deliverable) rows.push([tr('Deliverable'), subject.deliverable]);
    if (subject.acceptanceCriteria.length) rows.push([tr('Done when'), <ul key="c" className="list-disc space-y-0.5 pl-4">{subject.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul>]);
    if (subject.runId) rows.push([tr('Run'), <Link key="r" to={`/workflows/${encodeURIComponent(subject.runId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{subject.runId}</Link>]);
  } else if (subject.kind === 'gate') {
    rows.push([tr('Decision'), <Link key="t" to={`/tasks?id=${encodeURIComponent(subject.id)}`} className="text-primary hover:underline">{subject.title ?? subject.id}</Link>]);
    if (subject.objective) rows.push([tr('It checks'), <span key="o" className="whitespace-pre-wrap">{subject.objective}</span>]);
    if (subject.acceptanceCriteria.length) rows.push([tr('Approve when'), <ul key="c" className="list-disc space-y-0.5 pl-4">{subject.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul>]);
    if (subject.runObjective) rows.push([tr('Run objective'), <span key="ro" className="whitespace-pre-wrap">{subject.runObjective}</span>]);
    if (subject.runId) rows.push([tr('Run'), <Link key="r" to={`/workflows/${encodeURIComponent(subject.runId)}`} className="font-mono text-[12.5px] text-primary hover:underline">{subject.runId}</Link>]);
  } else {
    rows.push([tr('Run'), <Link key="r" to={`/workflows/${encodeURIComponent(subject.id)}`} className="font-mono text-[12.5px] text-primary hover:underline">{subject.id}</Link>]);
    if (subject.workflowId) rows.push([tr('Workflow'), <Mono key="w">{subject.workflowId}</Mono>]);
    if (subject.objective) rows.push([tr('Objective'), <span key="o" className="whitespace-pre-wrap">{subject.objective}</span>]);
    if (subject.tasks !== null) rows.push([tr('Tasks'), String(subject.tasks)]);
    if (subject.budgetUsd !== null) rows.push([tr('Budget'), `$${subject.budgetUsd}`]);
    if (subject.mandateScope) rows.push([tr('The agents'), <span key="s">{subject.mandateScope}</span>]);
  }
  return (
    <div data-testid="approval-subject">
      <SectionLabel>{tr('What you approve')}</SectionLabel>
      {subject.missing ? (
        <p className="rounded-lg border border-border bg-surface-2 p-3.5 text-[13px] text-muted">{subject.id.startsWith('run-') ? tr('The run') : tr('The task')} <Mono>{subject.id}</Mono> {tr('is no longer in this project.')}</p>
      ) : (
        <>
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 rounded-lg border border-border bg-surface-2 p-3.5 text-[13px]">
            {rows.map(([label, value]) => [<dt key={`${label}-t`} className="text-faint">{label}</dt>, <dd key={`${label}-d`} className="min-w-0 break-words">{value}</dd>])}
          </dl>
          {subject.kind === 'gate' && <GateWork subject={subject} />}
        </>
      )}
    </div>
  );
}

/** The work a gate validates, readable before deciding, and what its approval starts. */
function GateWork({ subject }: { subject: ApprovalSubject }) {
  const reviewed = subject.reviewed ?? [];
  const unlocks = subject.unlocks ?? [];
  return (
    <div className="mt-3 space-y-3" data-testid="gate-work">
      <div>
        <SectionLabel>{tr('Work to review before deciding')}</SectionLabel>
        {reviewed.length === 0
          ? <p className="rounded-lg border border-dashed border-border p-3.5 text-[13px] text-muted">{tr('No task result is recorded before this decision.')}</p>
          : <ol className="space-y-2">{reviewed.map((t) => <ReviewedTask key={t.id} task={t} />)}</ol>}
      </div>
      {unlocks.length > 0 && (
        <div>
          <SectionLabel>{tr('Approving starts')}</SectionLabel>
          <ul className="list-disc space-y-0.5 rounded-lg border border-border bg-surface-2 p-3.5 pl-8 text-[13px]">
            {unlocks.map((t) => <li key={t.id}><Link to={`/tasks?id=${encodeURIComponent(t.id)}`} className="text-primary hover:underline">{t.title ?? t.id}</Link>{t.type ? <span className="text-faint"> ({taskKind(t.type)})</span> : null}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

function ReviewedTask({ task }: { task: GateReviewedTask }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = task.deliverables.find((d) => d.id === open) ?? null;
  return (
    <li className="rounded-lg border border-border bg-surface-2 p-3.5 text-[13px]" data-testid="gate-reviewed-task">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <Link to={`/tasks?id=${encodeURIComponent(task.id)}`} className="font-medium text-primary hover:underline">{task.title ?? task.id}</Link>
        {task.status && <span className="text-xs text-faint">{tr(humanize(task.status))}</span>}
      </p>
      {task.summary && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{task.summary}</p>}
      {task.deliverables.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {task.deliverables.map((d) => (
            <button key={d.id} type="button" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-3">
              <BookOpen aria-hidden className="size-3.5 shrink-0" />
              <span>{open === d.id ? tr('Hide {name}', { name: d.name }) : tr('Read {name}', { name: d.name })}</span>
              <span className="font-normal text-muted">{tr('version {version}', { version: d.version })}</span>
            </button>
          ))}
        </div>
      ) : <p className="mt-1 text-xs text-faint">{tr('No deliverable was saved by this task.')}</p>}
      {shown && <div className="mt-2"><DeliverableReader id={shown.id} version={shown.version} name={shown.name} testId="gate-deliverable" maxHeight="max-h-[50vh]" /></div>}
    </li>
  );
}
