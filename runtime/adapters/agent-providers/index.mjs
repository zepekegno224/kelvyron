// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { ClaudeCodeProvider } from './claude-code.mjs';
import { CodexProvider } from './codex.mjs';
import { CommandAgentProvider } from './command.mjs';

const FACTORIES = new Map([['claude-code', (o) => new ClaudeCodeProvider(o)], ['codex', (o) => new CodexProvider(o)]]);
export const registerAgentProvider = (id, factory) => FACTORIES.set(id, factory);

// Additional providers can be declared purely in config: providers.agents.custom.<id> = { command, args }.
export function createAgentProviders(config, env = process.env) {
  const out = new Map();
  for (const [id, f] of FACTORIES) out.set(id, f({ config: config.providers?.agents?.[id] ?? {}, env }));
  for (const [id, c] of Object.entries(config.providers?.agents?.custom ?? {})) out.set(id, new CommandAgentProvider({ id, config: c, env }));
  return out;
}
