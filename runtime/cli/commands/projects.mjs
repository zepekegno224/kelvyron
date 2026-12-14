// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The projects one web UI shows (runtime/core/projects-registry.mjs): list them, and let the owner
// forget one (it is no longer shown nor run by the server) or bring it back. Nothing is deleted:
// forgetting writes a small "forgotten" file next to the project's registry entry, remembering
// removes that file. Refused inside agent sessions: an agent must not hide a project from its owner.
import { join } from 'node:path';
import { lstatSync, unlinkSync } from 'node:fs';
import { BootstrapError } from '../../core/util/errors.mjs';
import { terminalText } from '../../core/util/terminal.mjs';
import { atomicWrite } from '../../core/util/fs.mjs';
import { createRuntime } from '../../core/runtime.mjs';
import { globalHome, projectId } from '../../core/paths.mjs';
import { FORGOTTEN_FILE, PROJECT_ID_RE, registeredProjects } from '../../core/projects-registry.mjs';
import { table, agentContext } from './util.mjs';

function humanOnly(ctx, what) {
  const inAgent = agentContext(ctx.env);
  if (inAgent) throw new BootstrapError('UNAUTHORIZED', `${what} cannot be done from inside an agent session (${inAgent} is set). Run it yourself in a separate terminal.`);
}

/** The registered project an argument names: its id, or this folder's project when none is given. */
function pick(ctx, usage) {
  const all = registeredProjects(ctx.env);
  const arg = ctx.args[0];
  const id = arg === undefined || arg === true ? projectId(ctx.cwd) : String(arg);
  if (!PROJECT_ID_RE.test(id)) throw new BootstrapError('USAGE', `Give a project id (bootstrap projects list). Usage: ${usage}`);
  const p = all.find((x) => x.id === id);
  if (!p) throw new BootstrapError('NOT_FOUND', arg === undefined ? 'This folder is not a registered project (bootstrap init registers it).' : 'No registered project has that id (bootstrap projects list).');
  return p;
}

function audit(ctx, p, type) {
  try { createRuntime(p.root, { env: ctx.env }).audit.record(type, { projectId: p.id }, 'human'); } catch { /* recorded nowhere: the change still holds */ }
}

export const projectsCommands = {
  'projects list': {
    group: 'Project', class: 'READ_ONLY', summary: 'List the projects registered on this machine, as the web UI shows them', usage: 'bootstrap projects list',
    async run(ctx) {
      const here = projectId(ctx.cwd);
      const rows = registeredProjects(ctx.env).map((p) => ({ ...p, shown: p.forgotten ? 'forgotten' : 'shown', here: p.id === here ? 'here' : '' }));
      return { data: rows, text: table(rows.map((r) => ({ ...r, root: terminalText(r.root) })), [['id', 'ID'], ['shown', 'WEB UI'], ['here', ''], ['root', 'FOLDER']]) };
    },
  },
  'projects forget': {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Stop showing a project in the web UI and running its autopilot in the server (nothing is deleted)',
    usage: 'bootstrap projects forget [PROJECT_ID]',
    details: 'Without an id, the project of the current folder. The server no longer lists or opens it, and retires its autopilot within a minute (a chain already running finishes). Its folder, state, approvals and audit are kept, and the CLI still works in it. A server started in that folder still serves it. Undo: bootstrap projects remember PROJECT_ID.',
    async run(ctx) {
      humanOnly(ctx, 'Forgetting a project');
      const p = pick(ctx, this.usage);
      if (p.forgotten) return { data: { ...p, changed: false }, text: `${terminalText(p.root)} is already forgotten (bootstrap projects remember ${p.id} brings it back).` };
      atomicWrite(join(globalHome(ctx.env), 'projects', p.id, FORGOTTEN_FILE), `${JSON.stringify({ forgottenAt: new Date().toISOString() })}\n`, 0o600);
      audit(ctx, p, 'project.forgotten');
      return { data: { ...p, forgotten: true, changed: true }, text: `${terminalText(p.root)} is no longer shown in the web UI; its autopilot stops in the server within a minute.\nNothing was deleted: the folder and its data are kept, and the CLI still works there.\nUndo: bootstrap projects remember ${p.id}` };
    },
  },
  'projects remember': {
    group: 'Project', class: 'LOCAL_WRITE', summary: 'Show a forgotten project in the web UI again', usage: 'bootstrap projects remember [PROJECT_ID]',
    async run(ctx) {
      humanOnly(ctx, 'Remembering a project');
      const p = pick(ctx, this.usage);
      if (!p.forgotten) return { data: { ...p, changed: false }, text: `${terminalText(p.root)} is already shown.` };
      const file = join(globalHome(ctx.env), 'projects', p.id, FORGOTTEN_FILE);
      const st = lstatSync(file);
      if (!st.isFile()) throw new BootstrapError('INTEGRITY', `${file} is not a plain file written by "bootstrap projects forget"; look at it, then remove it yourself.`);
      unlinkSync(file);
      audit(ctx, p, 'project.remembered');
      return { data: { ...p, forgotten: false, changed: true }, text: `${terminalText(p.root)} is shown in the web UI again; its autopilot starts in the server within a minute.` };
    },
  },
};
