// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Texts written by the runtime (built-in workflow steps, risk classes, security checks, attention
// reasons, blockers, autopilot pauses, activity messages), shown in the interface language. The
// runtime keeps one English text for the audit log and the CLI; the interface translates it when it
// reads the API answer (services/api/mappers.ts). Only known texts and known sentence shapes are
// translated: anything else (a title or reason written by a person or a model, an error message from
// a provider) is shown as written. Its parts that are themselves runtime texts are translated.
import { getLanguage } from '.';
import { EVENT_FR, RUNTIME_FR } from './runtime-fr';

type Rule = readonly [RegExp, (m: RegExpExecArray, t: (s: string) => string) => string];

// Sentence shapes, most specific first. `t` translates a part when it is a runtime text itself.
const RULES: readonly Rule[] = [
  [/^(.+) \(for: ([\s\S]+)\)$/, (m, t) => `${t(m[1])} (pour : ${m[2]})`],
  [/^(.+) \(rework (\d+)\)$/, (m, t) => `${t(m[1])} (reprise ${m[2]})`],
  [/^Failed: ([\s\S]+?)\. Not retried automatically: ([\s\S]+)\.$/, (m, t) => `Échec : ${t(m[1])}. Pas de relance automatique : ${t(m[2])}.`],
  [/^Failed with a passing error \((.+)\); retried by itself \(retry (\d+) of (\d+)\)\.$/, (m) => `Échec dû à une erreur passagère (${m[1]}) ; relancée d'elle-même (relance ${m[2]} sur ${m[3]}).`],
  [/^An agent asks: ([\s\S]*)$/, (m) => `Un agent demande : ${m[1]}`],
  [/^Running for (\d+) min, beyond its (\d+) min limit: the execution may be stuck\.$/, (m) => `En cours depuis ${m[1]} min, au-delà de sa limite de ${m[2]} min : l'exécution est peut-être bloquée.`],
  [/^Autopilot paused: ([\s\S]*)$/, (m, t) => `Pilote automatique en pause : ${t(m[1])}`],
  [/^Approval (apr-[\w-]+) has waited (\d+) h for a decision\.$/, (m) => `L'approbation ${m[1]} attend une décision depuis ${m[2]} h.`],
  [/^No progress after (\d+) attempts in a row \((.*)\)\. Look at the blocked or failed task, fix the cause, then turn the autopilot on again\.$/,
    (m) => `Aucun progrès après ${m[1]} tentatives d'affilée (${m[2]}). Regardez la tâche bloquée ou en échec, corrigez la cause, puis réactivez le pilote automatique.`],
  [/^Budget reached: \$(\S+) spent of the \$(\S+) allowed for this run\. Raise it with "(.+)", then turn the autopilot on again\.$/,
    (m) => `Budget atteint : ${m[1]} $ dépensés sur les ${m[2]} $ autorisés pour cette exécution. Augmentez-le avec "${m[3]}", puis réactivez le pilote automatique.`],
  [/^the error \((.+)\) is not a passing one$/, (m) => `l'erreur (${m[1]}) n'est pas passagère`],
  [/^its retry budget \((\d+)\) is used$/, (m) => `son budget de relances (${m[1]}) est épuisé`],
  [/^(\d+) automatic retr(?:y|ies) already made$/, (m) => `${m[1]} relance${m[1] === '1' ? '' : 's'} automatique${m[1] === '1' ? '' : 's'} déjà faite${m[1] === '1' ? '' : 's'}`],
  [/^awaiting approval (apr-[\w-]+) \((\S+) on ([\s\S]+)\)$/, (m) => `en attente de l'approbation ${m[1]} (${m[2]} sur ${m[3]})`],
  [/^awaiting approval (apr-[\w-]+)$/, (m) => `en attente de l'approbation ${m[1]}`],
  [/^(task-[\w-]+): ([\s\S]+)$/, (m, t) => `${m[1]} : ${t(m[2])}`],
  [/^cancelled by (.+)$/, (m) => `annulée par ${m[1]}`],
  [/^Requester reason \(unverified\): ([\s\S]*)$/, (m) => `Raison du demandeur (non vérifiée) : ${m[1]}`],
  // Security report details with counts.
  [/^(\d+) entries, chain intact, signed$/, (m) => `${m[1]} entrées, chaîne intacte, signée`],
  [/^(\d+) entries, chain intact, no signing key loaded$/, (m) => `${m[1]} entrées, chaîne intacte, aucune clé de signature chargée`],
  [/^integrity problem: ([\s\S]+)$/, (m) => `problème d'intégrité : ${m[1]}`],
  [/^(\d+) tampered record\(s\)$/, (m) => `${m[1]} enregistrement(s) altéré(s)`],
  [/^(\d+) record\(s\) verified$/, (m) => `${m[1]} enregistrement(s) vérifié(s)`],
  [/^invalid collections: ([\s\S]+)$/, (m) => `collections invalides : ${m[1]}`],
  [/^(\d+) collection\(s\) valid$/, (m) => `${m[1]} collection(s) valide(s)`],
  [/^approval daemon unavailable: ([\s\S]+); approvals fail closed$/, (m) => `démon d'approbation indisponible : ${m[1]} ; les approbations échouent de façon sûre`],
  [/^Enabled: a human session plus a passkey assertion with user verification per decision, bound to the approval \((\d+) passkey\(s\), verified (by the approval daemon|in this process)\)\.$/,
    (m) => `Activé : une session humaine plus une confirmation par clé d'accès avec vérification de l'utilisateur à chaque décision, liée à l'approbation (${m[1]} clé(s) d'accès, vérifiée(s) ${m[2] === 'in this process' ? 'dans ce processus' : 'par le démon d\'approbation'}).`],
  // Isolation self-test recorded by "kelvyron doctor".
  [/^bubblewrap sandbox started; (\d+) probe\(s\) denied inside the sandbox \((.+)\); all (\d+) boundary probes denied$/,
    (m) => `sandbox bubblewrap démarrée ; ${m[1]} sonde(s) refusée(s) dans la sandbox (${m[2]}) ; les ${m[3]} sondes de frontière sont toutes refusées`],
  [/^(\d+) probe\(s\) denied inside the sandbox \((.+)\)$/, (m) => `${m[1]} sonde(s) refusée(s) dans la sandbox (${m[2]})`],
  [/^not denied: ([\s\S]+)$/, (m) => `non refusé : ${m[1]}`],
  [/^Last self-test (\S+) \((PASS|FAIL|SKIP)\) is out of date: ([\s\S]+)\. Run "kelvyron doctor" again\.$/, (m, t) => `Le dernier autotest (${m[1]}, ${m[2]}) est périmé : ${t(m[3])}. Relancez "kelvyron doctor".`],
  [/^the kernel changed since \((.+) then, (.+) now\)$/, (m) => `le noyau a changé depuis (${m[1]} alors, ${m[2]} maintenant)`],
  [/^The recorded self-test cannot be trusted: ([\s\S]+)\. Run "kelvyron doctor" again\.$/, (m, t) => `L'autotest enregistré n'est pas fiable : ${t(m[1])}. Relancez "kelvyron doctor".`],
  // Activity: "<type> by <actor> (facts)", from GET /activity.
  [/^([a-z][\w-]*(?:\.[\w-]+)+) by ([^()]+?)( \([\s\S]*\))?$/, (m) => `${EVENT_FR[m[1]] ?? m[1]} par ${m[2]}${m[3] ?? ''}`],
];

function translate(text: string, depth: number): string {
  if (Object.hasOwn(RUNTIME_FR, text)) return RUNTIME_FR[text];
  if (depth > 3) return text;
  for (const [re, fr] of RULES) {
    const m = re.exec(text);
    if (m) return fr(m, (s) => translate(s, depth + 1));
  }
  return text;
}

/** A runtime text in the interface language (French when chosen; otherwise as written). */
export function runtimeText(text: string): string {
  return getLanguage() === 'fr' && text ? translate(text, 0) : text;
}
export function runtimeTextOrNull(text: string | null): string | null {
  return text === null ? null : runtimeText(text);
}
