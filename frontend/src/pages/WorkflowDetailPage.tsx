// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AlertTriangle, ArrowLeft, Radar, Target } from 'lucide-react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { selectors, useResource } from '../hooks/useResource';
import { Card, Field, ProgressBar } from '../components/shared/Card';
import { Resource } from '../components/shared/Resource';
import { StatusBadge } from '../components/shared/StatusBadge';
import { EmptyState } from '../components/shared/states';
import { StageGraph } from '../components/workflows/StageGraph';
import { AgentMatrix, DefinitionPanel, RunEventsPanel, RunTasks, ValidationList } from '../components/workflows/RunPanels';
import { runHref, validTraceId } from '../components/control/trace';
import { RunChain } from '../components/workflows/RunChain';
import { dateTime, relativeTime } from '../utils/format';
import { agentGateKeys } from '../utils/objective';
import { tr } from '../i18n';
import { runtimeText } from '../i18n/runtime';
import { ProjectRef } from '../components/shared/ProjectRef';

/**
 * Workflow run page (Manage > Workflows > a run): everything about one run on one page, every
 * section open: header and status, stage graph and timeline, agents per stage,
 * validation results, execution events, process template, tasks of the run. Read only. A prominent
 * link opens the same run in the Control center to supervise it live. The id is validated.
 */
export function WorkflowDetailPage() {
  const { runId } = useParams();
  if (!validTraceId(runId)) return <Navigate to="/workflows" replace />;
  return <RunPage runId={runId} />;
}

function RunPage({ runId }: { runId: string }) {
  const navigate = useNavigate();
  const runs = useResource(selectors.workflows);
  const tasks = useResource(selectors.tasks);
  const approvals = useResource(selectors.approvals);
  return (
    <Resource state={runs} label={tr('Loading workflow run')}>
      {(list) => {
        const run = list.find((r) => r.id === runId);
        if (!run) return <Card><EmptyState title={tr('Workflow run not found')}>{tr('No run with id')} <code className="font-mono">{runId}</code> {tr('was returned by the runtime.')} <Link to="/workflows" className="text-primary hover:underline">{tr('Back to workflows')}</Link></EmptyState></Card>;
        const runTasks = (tasks.data ?? []).filter((t) => t.workflowRunId === run.id);
        const stage = run.stages.find((s) => s.key === run.currentStage);
        const agentGates = agentGateKeys(run, approvals.data ?? []);
        return (
          <div className="space-y-5" data-testid="workflow-detail">
            <Link to="/workflows" className="inline-flex items-center gap-1 text-xs text-muted transition-colors hover:text-text"><ArrowLeft aria-hidden className="size-3" />{tr('All workflow runs')}</Link>
            <header className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.02em]">{run.name}</h2>
                  <StatusBadge status={run.status} />
                </div>
                <p className="mt-1 font-mono text-[11.5px] text-faint">{run.id}<span className="mx-1.5 text-border-strong">/</span>{tr('definition {id}', { id: run.workflowId })}</p>
              </div>
              <div className="flex flex-wrap gap-2">
              <Link to={`/objectives/${encodeURIComponent(run.id)}`} className="inline-flex h-9 items-center gap-2 rounded-md border border-border-strong bg-surface-2 px-3.5 text-[13px] font-medium hover:bg-surface-3">
                <Target aria-hidden className="size-4" />{tr('Objective view')}
              </Link>
              <Link to={runHref(run.id)} className="inline-flex h-9 items-center gap-2 rounded-md bg-primary-strong px-3.5 text-[13px] font-medium text-on-primary hover:opacity-90">
                <Radar aria-hidden className="size-4" />{tr('Open in Control center')}
              </Link>
              </div>
            </header>
            <RunChain run={run} />

            <Card bodyClassName="">
              <dl className="grid grid-cols-2 divide-border md:grid-cols-5 md:divide-x">
                <div className="px-4 py-3"><Field label={tr('Project')}><ProjectRef id={run.projectId} className="text-primary hover:underline" /></Field></div>
                <div className="px-4 py-3"><Field label={tr('Current stage')}><span>{stage?.title ?? tr('none')}</span>{run.currentStage && <span className="block font-mono text-[11px] text-faint">{run.currentStage}</span>}</Field></div>
                <div className="px-4 py-3"><Field label={tr('Progress')}><div className="w-full max-w-32"><ProgressBar value={run.progress} label={tr('{name} progress', { name: run.name })} /></div></Field></div>
                <div className="px-4 py-3"><Field label={tr('Started')}><span className="tabular-nums">{dateTime(run.startedAt)}</span></Field></div>
                <div className="px-4 py-3"><Field label={tr('Updated')}><span className="tabular-nums" title={dateTime(run.updatedAt)}>{relativeTime(run.updatedAt)}</span></Field></div>
              </dl>
              <section aria-label={tr('Run blockers')} className="border-t border-border px-4 py-3">
                {run.blockers.length ? (
                  <ul className="space-y-1">
                    {run.blockers.map((b) => <li key={b} className="flex gap-2 text-[13px] text-warning"><AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />{runtimeText(b)}</li>)}
                  </ul>
                ) : <p className="text-[13px] text-muted">{tr('No blocker reported for this run.')}</p>}
              </section>
            </Card>

            <Card title={tr('Stages and dependencies')} bodyClassName="">
              {run.stages.length ? <StageGraph stages={run.stages} tasks={runTasks} current={run.currentStage} approvals={approvals.data ?? []} blockers={run.blockers} runId={run.id} agentGates={agentGates} expandAll /> : <EmptyState title={tr('No stages reported')} />}
            </Card>

            <Card title={tr('Agents per stage')}>
              <AgentMatrix run={run} tasks={runTasks} agentGates={agentGates} selectedAgent={null} onSelectAgent={(a) => navigate(`/agents?id=${encodeURIComponent(a)}`)} />
            </Card>

            <div className="grid items-start gap-5 xl:grid-cols-2">
              <Card title={tr('Validation results')}><ValidationList run={run} /></Card>
              <Card title={tr('Process template')}><DefinitionPanel run={run} /></Card>
            </div>

            <div className="grid items-start gap-5 xl:grid-cols-2">
              <Card title={tr('Tasks of this run ({n})', { n: runTasks.length })}>
                {tasks.status === 'error' ? <p className="text-[13px] text-muted">{tr('Tasks unavailable.')}</p> : <RunTasks run={run} tasks={tasks.data ?? []} />}
              </Card>
              <Card title={tr('Execution events')} bodyClassName="">
                <RunEventsPanel run={run} />
              </Card>
            </div>
          </div>
        );
      }}
    </Resource>
  );
}
