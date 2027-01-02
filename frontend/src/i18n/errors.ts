// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// An error message in the interface language, translated where it is shown: the error keeps its English
// text, so a language chosen after it happened applies too. Known messages of the interface are in
// fr/errors.ts, those with a variable part below; what remains may be a text of the runtime. Any other
// text (an error of the browser or of a provider) is shown as written.
import { FR, getLanguage, tr } from '.';
import { runtimeText } from './runtime';

const RULES: readonly (readonly [RegExp, (m: RegExpExecArray) => string])[] = [
  [/^The runtime answered with HTTP (\d+)\.$/, (m) => `KELVYRON a répondu par une erreur (HTTP ${m[1]}).`],
  [/^The runtime does not provide (\S+) yet\.$/, (m) => `Cette version de KELVYRON ne fournit pas encore ${m[1]}.`],
  [/^(\S+) did not return JSON\. No KELVYRON runtime API is serving this address\.$/, (m) => `${m[1]} n'a pas renvoyé la réponse attendue. KELVYRON n'est pas servi à cette adresse.`],
  [/^Unexpected payload shape from (\S+)\.$/, (m) => `La réponse de KELVYRON pour ${m[1]} est inattendue.`],
  [/^(.+) is not available from this runtime yet\. The backend needs (.+)\.$/, (m) => `Pas encore disponible dans cette version de KELVYRON : ${tr(m[1])}. Le serveur doit fournir ${m[2]}.`],
  [/^Demo mode cannot (.+)\. Nothing was changed\.$/, (m) => `Le mode démonstration ne peut pas ${tr(m[1])}. Rien n'a été modifié.`],
];

// An answer of the server that the page could not read (services/api/mappers.ts, services/auth/webauthn.ts).
const UNREADABLE: ReadonlySet<string> = new Set([
  'expected a decision binding', 'expected a grant or null', 'expected an execution', 'expected a mission', 'not a created objective',
  'not a workflow chain result', 'expected the result of a provider check', 'expected an audit integrity report', 'expected a policy set',
  'expected an attention summary', 'expected a list payload', 'expected the change of a file', 'expected a task detail', 'expected a task graph',
  'expected a workflow definition', 'expected a mission log', 'expected a deliverable', 'expected text content', 'not a usage report',
  'not provider settings', 'not project settings', 'not a settings change binding', 'not a provider change binding', 'unknown change',
  'not base64url',
]);

export function errorText(message: string): string {
  if (getLanguage() !== 'fr') return message;
  if (Object.hasOwn(FR, message)) return FR[message];
  if (UNREADABLE.has(message)) return `La réponse de KELVYRON n'a pas la forme attendue (${message}).`;
  for (const [re, fr] of RULES) {
    const m = re.exec(message);
    if (m) return fr(m);
  }
  return runtimeText(message);
}
