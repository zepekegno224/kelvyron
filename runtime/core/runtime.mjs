// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Runtime assembly. Both interaction modes (CLI_FIRST and AGENT_FIRST) construct the same runtime:
// the same state manager, guard, engines and providers. There is no second orchestration path.
import { readRegularFile, readHead } from './util/fs.mjs';
import { join, dirname } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { projectPaths, globalHome } from './paths.mjs';
import { loadConfig } from './config/config.mjs';
import { loadSchema } from './util/schemas.mjs';
import { Logger } from './util/logger.mjs';
import { StateManager, FileStorage } from './state-manager/state-manager.mjs';
import { KelvyronError } from './util/errors.mjs';
import { SqliteStorage, sqliteAvailable } from './state-manager/sqlite-storage.mjs';
import { AuditLog } from '../security/audit-log.mjs';
import { AuthorizationStore, loadSigningKey } from '../security/authorization-store.mjs';
import { ApprovalEngine, WEB_CHANNEL } from '../security/approval-engine.mjs';
import { RemoteApprover } from '../security/approver-client.mjs';
import { ExecutionGuard } from '../security/execution-guard.mjs';
import { TaskEngine } from './task-engine/task-engine.mjs';
import { WorkflowEngine } from './workflow-engine/workflow-engine.mjs';
import { ValidationEngine } from './validation/validation-engine.mjs';
import { runWorkspaceCommand } from '../security/execution-boundary.mjs';
import { ResourceManager } from './resource-manager/resource-manager.mjs';
import { ContextManager } from './context/context-manager.mjs';
import { RecoveryEngine } from './recovery/recovery-engine.mjs';
import { IdempotencyStore } from './recovery/idempotency.mjs';
import { DelegationEngine } from './delegation/delegation-engine.mjs';
import { MissionService } from './execution/mission-service.mjs';
import { AgentRegistry } from '../agents/registry.mjs';
import { MessageBus } from '../agents/communication.mjs';
import { createAIProviders } from '../adapters/ai-providers/index.mjs';
import { ModelRegistry } from '../adapters/ai-providers/model-registry.mjs';
import { AIService } from '../adapters/ai-providers/ai-service.mjs';
import { createAgentProviders } from '../adapters/agent-providers/index.mjs';
import { GitAdapter } from '../adapters/git/git-adapter.mjs';
import { GitGuard } from '../adapters/git/git-guard.mjs';
import { SourceStore } from '../adapters/research/research.mjs';
import { WebResearch } from '../adapters/research/web-research.mjs';
import { KnowledgeStore } from '../../company/knowledge/knowledge-store.mjs';
import { DeliverableStore } from '../../company/deliverables/deliverable-store.mjs';
import { Orchestrator } from './orchestrator/orchestrator.mjs';
import { createSecretSource, migrateProviderSecrets, localSecretCount, LOCAL_SECRETS_IGNORED } from '../security/provider-secrets.mjs';
import { envFlag, envValue } from './util/env.mjs';

export const VERSION = '0.1.0';

export function createRuntime(root, { env = process.env, overrides = {} } = {}) {
  const paths = projectPaths(root, env);
  const { config, warnings, sources } = loadConfig(root, { env, overrides });
  const home = globalHome(env);
  // Inside an agent sandbox the KELVYRON home is an empty tmpfs: keys are never created there.
  const insideSandbox = envFlag(env, 'SANDBOX');
  // Every signed audit line carries a MAC, so the first line is enough: read only the head of the
// file, whatever its size (audit A47-12: a large signed log is never mistaken for unsigned data).
  const hasSigned = (file, marker) => readHead(file, 64 * 1024).includes(marker);
  const anchorDir = join(home, 'audit-anchors');
  const audit = new AuditLog(paths.audit, insideSandbox ? null : loadSigningKey(home, 'audit', { signedData: () => existsSync(join(dirname(paths.audit), 'head.json')) || existsSync(join(anchorDir, `${paths.projectId}.json`)) || hasSigned(paths.audit, '"mac"') }), { anchor: { dir: anchorDir, projectId: paths.projectId } });
  const logger = new Logger(join(paths.base, 'logs', 'runtime.jsonl'));
  // KELVYRON_STORAGE overrides the configured backend (used to run the test suite on both).
  const backend = resolveBackend(envValue(env, 'STORAGE') || config.storage?.backend, paths);
  config.storage = { ...config.storage, resolved: backend };
  const storage = createStorage(backend, paths);
  const state = new StateManager({
    storage, audit, logger,
    schemas: { tasks: loadSchema('task'), workflowRuns: undefined, agents: loadSchema('agent-state'), project: loadSchema('project') },
  });
  const store = new AuthorizationStore(paths.approvals, loadSigningKey(home, 'approval', { signedData: () => hasSigned(paths.approvals, '"signature"') }));
  // security.approver.mode = "daemon" (global config only): grants come from the separate approver
  // identity (kelvyron-approverd); otherwise the default in-process single-user mode.
  const approverCfg = config.security.approver ?? {};
  if (approverCfg.mode !== undefined && !['in-process', 'daemon'].includes(approverCfg.mode)) throw new KelvyronError('VALIDATION', `security.approver.mode must be "in-process" or "daemon", not ${JSON.stringify(approverCfg.mode)}`);
  const remote = approverCfg.mode === 'daemon' ? new RemoteApprover(approverCfg) : null;
  // The web approval channel (passkey step-up per decision) is trusted unless the human
  // turned it off in the global config (security.web.decisions = false). In in-process
  // mode it is trusted only when the human accepted that risk (security.web.allowInProcessDecisions):
  // by default web decisions need the separate approver identity.
  const webChannel = config.security.web?.decisions !== false && (remote !== null || config.security.web?.allowInProcessDecisions === true);
  const trustedChannels = [...(config.security.trustedApprovalChannels ?? ['cli-tty']), ...(webChannel ? [WEB_CHANNEL] : [])];
  const approvals = new ApprovalEngine({ store, audit, trustedChannels, remote });
  const guard = new ExecutionGuard({ approvals, audit, preAuthorized: config.security.preAuthorized });
  const tasks = new TaskEngine({ state, audit, config });
  const workflows = new WorkflowEngine({ state, tasks, audit, approvals, extraDirs: [join(paths.base, 'workflows')], companyOs: config.companyOs });
  // Workspace-derived commands (quality gates, detected tests) run only in the validation sandbox.
  const validation = new ValidationEngine({ audit, commandRunner: (o) => runWorkspaceCommand({ ...o, config, paths, audit, hostEnv: env }) });
  const resources = new ResourceManager({ state, config, audit });
  const context = new ContextManager({ state, root: paths.root, budgetChars: config.resources.contextBudgetChars });
  const recovery = new RecoveryEngine({ state, tasks, audit, config });
  const idempotency = new IdempotencyStore({ state, audit });
  const agents = new AgentRegistry({ state, audit, customDir: join(paths.base, 'agents') });
  const bus = new MessageBus({ state, audit });
  const delegation = new DelegationEngine({ state, tasks, agents, bus, audit });
  // Keys stored from the web UI reach the AI providers and web research only (never agent CLIs or
  // workspace commands), fetched when a call needs them; an environment variable wins. Daemon mode:
  // the approval daemon holds them and releases one per call (audited, rate limited). In-process:
  // encrypted at rest with a keyring-held key; clear-text entries are migrated when the keyring works.
  // No source inside an agent sandbox.
  const secrets = insideSandbox ? null : createSecretSource({ env, remote });
  if (!insideSandbox) {
    if (remote) { if (localSecretCount(env)) warnings.push(LOCAL_SECRETS_IGNORED); }
    else { const m = migrateProviderSecrets(env); if (m.warning) warnings.push(m.warning); if (m.migrated) audit.record('provider.keys.encrypted', { migrated: m.migrated }, 'system'); }
  }
  const aiEnv = env;
  const aiProviders = createAIProviders(config, aiEnv, { secrets });
  const models = new ModelRegistry({ providers: aiProviders, config, state });
  const ai = new AIService({ providers: aiProviders, registry: models, guard, audit, resources, config, logger, env: aiEnv, secrets, state });
  const agentProviders = createAgentProviders(config, env);
  const git = new GitAdapter({ root: paths.root, guard, audit });
  const gitGuard = new GitGuard({ git, guard, audit, config });
  const missions = new MissionService({ state, paths, providers: agentProviders, guard, audit, git, config, resources });
  // A mission waiting for its approval ends with the request that was refused, or with its task.
  approvals.onRefused = (a) => { if (a.action === 'agent.execute' && a.target?.startsWith('task:')) missions.closeAwaiting(a.target.slice(5), 'never started: its approval was refused'); };
  tasks.onClosed = (id) => missions.closeAwaiting(id, 'never started: its task is closed');
  const sourcesStore = new SourceStore({ state, audit });
  const webResearch = new WebResearch({ config, env: aiEnv, guard, audit, sources: sourcesStore, secrets });
  const knowledge = new KnowledgeStore({ state, audit, approvals });
  const deliverables = new DeliverableStore({ state, paths, audit, approvals, language: config.language ?? null });
  const rt = {
    version: VERSION, root: paths.root, paths, env, config, configWarnings: warnings, configSources: sources, home,
    audit, logger, state, approvals, guard, secrets, tasks, workflows, validation, resources, context, recovery, idempotency,
    agents, bus, delegation, aiProviders, models, ai, agentProviders, git, gitGuard, missions, sources: sourcesStore, webResearch, knowledge, deliverables,
    initialized: () => Boolean(state.getSingleton('project')),
  };
  rt.orchestrator = new Orchestrator(rt);
  return rt;
}

export function createStorage(backend, paths) {
  if (backend === 'sqlite') return new SqliteStorage(paths);
  if (backend === 'file') return new FileStorage(paths);
  throw new KelvyronError('VALIDATION', `Unknown storage backend ${backend} (file or sqlite)`);
}

// Explicit choice wins. "auto": a project that already has JSON state stays on file storage; a
// project with no state yet uses SQLite (falls back to file when node:sqlite is unavailable).
export function resolveBackend(choice, paths) {
  if (choice === 'file' || choice === 'sqlite') return choice;
  const hasFileState = existsSync(paths.state) && readdirSync(paths.state).some((f) => f.endsWith('.json'));
  if (hasFileState) return 'file';
  if (existsSync(paths.stateDb ?? join(paths.base, 'state.db'))) return 'sqlite';
  return sqliteAvailable() ? 'sqlite' : 'file';
}
