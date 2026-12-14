// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { AnthropicProvider } from './anthropic.mjs';
import { OpenAIProvider } from './openai.mjs';
import { GeminiProvider } from './gemini.mjs';
import { OllamaProvider } from './ollama.mjs';
import { XAIProvider } from './xai.mjs';
import { ScriptedProvider } from './scripted.mjs';
import { envValue } from '../../core/util/env.mjs';

// Provider factories. New providers register here (or through registerAIProvider) without any
// change to the orchestration core.
const FACTORIES = new Map([
  ['anthropic', (o) => new AnthropicProvider(o)], ['openai', (o) => new OpenAIProvider(o)],
  ['gemini', (o) => new GeminiProvider(o)], ['xai', (o) => new XAIProvider(o)], ['ollama', (o) => new OllamaProvider(o)],
]);
export const registerAIProvider = (id, factory) => FACTORIES.set(id, factory);

export function createAIProviders(config, env = process.env, { secrets = null } = {}) {
  const providers = new Map();
  for (const [id, f] of FACTORIES) providers.set(id, f({ config: config.providers?.ai?.[id] ?? {}, env, secrets }));
  if (envValue(env, 'ENABLE_SCRIPTED_PROVIDER') === '1') providers.set('scripted', new ScriptedProvider({ env }));
  return providers;
}
