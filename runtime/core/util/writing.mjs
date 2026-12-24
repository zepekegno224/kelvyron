// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Writing rule given to every model that writes text for KELVYRON: the system prompt of every AI
// call (adapters/ai-providers/ai-service.mjs) and the prompt of every agent mission
// (adapters/agent-providers/base.mjs missionPrompt).
import { KelvyronError } from './errors.mjs';

export const WRITING_RULES = 'Writing rule: never use the em dash character "\u2014" in any text you write (deliverables, summaries, findings, comments, documentation). Use a comma, a colon, parentheses or a new sentence instead.';

// Project language (config "language": "en" or "fr"). When it is set, every AI call and agent
// mission is asked to write in it; the JSON field names and enumerated values stay as specified.
// Not set: no language rule (the models answer in the language of the request).
export const LANGUAGES = Object.freeze(['en', 'fr']);
const LANGUAGE_NAMES = { en: 'English', fr: 'French' };
/** The project language, or null when not set. A wrong value fails, never ignored. */
export function languageOf(config) {
  const l = config?.language;
  if (l === undefined || l === null) return null;
  if (!LANGUAGES.includes(l)) throw new KelvyronError('VALIDATION', `language must be one of ${LANGUAGES.join(', ')} (got ${JSON.stringify(l)})`);
  return l;
}
export const languageRule = (language) => (LANGUAGE_NAMES[language]
  ? `Language rule: write every text you produce (content, summaries, findings, comments, messages) in ${LANGUAGE_NAMES[language]}. Keep JSON field names, identifiers, enumerated values (such as evidence levels), code and file names exactly as specified.`
  : '');
/** The language of a workflow run, given by the task or the run id, or null. A run started from the
 *  web UI records the interface language of the person who started it ("language" on the run); it is
 *  used when the project has no language of its own, so the agents write in the language the person
 *  reads. An unknown or unreadable value gives null (no language rule), never an error. */
export function runLanguage(state, { taskId = null, runId = null } = {}) {
  try {
    const id = runId ?? (taskId ? state?.get('tasks', taskId)?.workflowRunId : null);
    const l = id ? state.get('workflowRuns', id)?.language : null;
    return LANGUAGES.includes(l) ? l : null;
  } catch { return null; }
}
/** The writing rules for a language ("en", "fr" or null). */
export const writingRules = (language) => [WRITING_RULES, languageRule(language)].filter(Boolean).join('\n');

// The language of an objective written in French, or null. Used for a run started without a language
// (a terminal, an API call) in a project that has none: the agents and the fixed texts of a workflow
// (task titles and criteria are in English) then still write in the language of the person's request.
// Conservative: "fr" only when French function words clearly outnumber English ones (at least 3, and
// twice as many); anything else gives null (no language rule, as before).
const FR_WORDS = new Set(['le', 'la', 'les', 'des', 'du', 'un', 'une', 'et', 'est', 'pour', 'avec', 'sans', 'dans', 'qui', 'que', 'sur', 'par', 'aux', 'au', 'ce', 'cette', 'ces', 'ses', 'nous', 'vous', 'ou', 'mais', 'donc', 'sont', 'doit', 'chaque', 'entre', 'aussi', 'petit', 'ligne', 'afficher', 'livrer']);
const EN_WORDS = new Set(['the', 'and', 'is', 'are', 'for', 'with', 'without', 'in', 'that', 'of', 'to', 'an', 'this', 'be', 'each', 'must', 'should', 'from', 'by', 'it', 'or']);
export function detectObjectiveLanguage(text) {
  const words = String(text ?? '').toLowerCase().replace(/`[^`]*`/g, ' ').split(/[^a-zà-öø-ÿœ']+/).map((w) => w.replace(/^.*'/, '')).filter(Boolean);
  let fr = 0; let en = 0;
  for (const w of words) { if (FR_WORDS.has(w)) fr++; if (EN_WORDS.has(w)) en++; }
  fr += Math.min(3, (String(text ?? '').match(/[àâçéèêëîïôùûœ]/gi) ?? []).length);
  return fr >= 3 && fr >= 2 * en ? 'fr' : null;
}
