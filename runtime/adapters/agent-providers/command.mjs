// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Generic agent provider for any CLI agent. No CLI conventions are assumed: the configuration states
// the command, argument template and how the mission prompt is delivered ({prompt} placeholder or
// stdin), plus the capabilities it supports. Anything not declared is reported as unsupported.
import { AgentProvider, CAPABILITY_KEYS, detectCommand, runProcess, missionPrompt, readText, missionFiles, agentEnv, unsupported } from './base.mjs';

export class CommandAgentProvider extends AgentProvider {
  constructor({ id, config, env }) { super({ id, config, env }); }
  detect() { return this.config.command ? detectCommand(this.config.command, this.config.versionArgs ?? ['--version'], { prefixArgs: this.prefixArgs(), env: this.env }) : { available: false, detail: 'no command configured' }; }
  capabilities() {
    const declared = this.config.capabilities ?? {};
    const base = {
      nonInteractiveExecution: { supported: true, via: 'configured command' },
      structuredResult: { supported: true, via: 'KELVYRON_RESULT block in stdout' },
      cancellation: { supported: true, via: 'signal to the process group' },
      worktreeIsolation: { supported: true, via: 'runs in the mission working directory' },
      nativePermissions: this.config.sandbox ? { supported: true, via: this.config.sandbox } : unsupported('no sandbox declared'),
    };
    return Object.fromEntries(CAPABILITY_KEYS.map((k) => {
      const d = declared[k];
      if (d !== undefined) return [k, typeof d === 'object' ? d : (d ? { supported: true, via: 'declared in config' } : unsupported('declared unsupported in config'))];
      return [k, base[k] ?? unsupported('not declared for this command provider')];
    }));
  }
  async execute(mission, { dir, cwd, projectRoot, timeoutMs, extension, onSpawn, signal, sandbox }) {
    const f = missionFiles(dir);
    const prompt = missionPrompt(mission);
    const viaStdin = !(this.config.args ?? []).some((a) => a.includes('{prompt}'));
    const args = [...this.prefixArgs(), ...(this.config.args ?? []).map((a) => a.replaceAll('{prompt}', prompt).replaceAll('{cwd}', cwd))];
    const run = await runProcess({ command: this.config.command, args, cwd, env: agentEnv(this.env, { missionId: mission.id, projectRoot: projectRoot ?? cwd }), outFile: f.out, errFile: f.err, timeoutMs, extension, onSpawn, stdin: viaStdin ? prompt : null, signal, sandbox });
    const stderr = readText(f.err);
    const raw = { exitCode: run.exitCode, signal: run.signal ?? null, timedOut: run.timedOut, cancelled: run.cancelled, error: run.error ?? null, text: readText(f.out), sessionId: null, events: 0, usage: { reported: false }, stderrTail: stderr.slice(-2000) };
    raw.errorInfo = raw.error || raw.exitCode !== 0 || raw.timedOut || raw.cancelled ? this.classifyError({ ...raw, stderr }) : null;
    return raw;
  }
}
