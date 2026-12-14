// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// xAI API (Grok models). The API is compatible with OpenAI chat completions: same request, response,
// tool calls and json_schema structured output. Differences handled here: the destination, the key
// variable (XAI_API_KEY), models that do not generate text (image and video generation) left out of
// discovery, and reasoning tokens counted as output when the API reports them apart.
import { OpenAIProvider } from './openai.mjs';

const NOT_TEXT = /(^|[-_.])(image|imagine|video|embed|embedding|tts|audio|voice)([-_.]|$)/i;

export class XAIProvider extends OpenAIProvider {
  constructor(opts) { super({ ...opts, id: 'xai' }); }
  get keyEnv() { return 'XAI_API_KEY'; }
  get defaultBase() { return 'https://api.x.ai'; }
  async listModels(opts) {
    return (await super.listModels(opts)).map((m) => (NOT_TEXT.test(m.id) ? { ...m, embeddingOnly: true } : m));
  }
  usageOf(u) {
    const base = super.usageOf(u);
    // xAI reports reasoning tokens in completion_tokens_details; they are billed as output. They are
    // added only when the total shows they are not already part of completion_tokens.
    const reasoning = u?.completion_tokens_details?.reasoning_tokens;
    if (Number.isFinite(reasoning) && reasoning > 0 && Number.isFinite(u?.total_tokens) && u.total_tokens === (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0) + reasoning) {
      base.outputTokens = (base.outputTokens ?? 0) + reasoning;
    }
    return base;
  }
}
