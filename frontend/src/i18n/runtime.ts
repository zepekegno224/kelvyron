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

// Parts of the sentence shapes below.
const WHAT_FR: Readonly<Record<string, string>> = {
  'The answer': 'La réponse', 'The comment': 'Le commentaire', 'The message': 'Le message',
  'The note': 'La note', 'The objective': 'L\'objectif', 'The reason': 'La raison',
};
const NOTHING_FR: Readonly<Record<string, string>> = { decided: 'décidé', approved: 'approuvé', created: 'créé', changed: 'modifié', accepted: 'accepté' };
const BWRAP_FR: Readonly<Record<string, string>> = {
  'does not exist': 'n\'existe pas',
  'is a symbolic link; refusing': 'est un lien symbolique ; refusé',
  'is not a regular file': 'n\'est pas un fichier ordinaire',
  'is not owned by root': 'n\'appartient pas à root',
  'is writable by group or other': 'est modifiable par le groupe ou les autres',
  'is setuid or setgid; the dedicated copy must not be': 'est setuid ou setgid ; la copie dédiée ne doit pas l\'être',
  'is not executable by this user (group membership?)': 'n\'est pas exécutable par cet utilisateur (appartenance au groupe ?)',
};

// What a decision gate asks: its title, what the agents could not settle, and what approving starts
// (gateSummary of the runtime). The text is limited to 1000 characters, so any part may be cut.
function gateReason(text: string, t: (s: string) => string): string {
  const m = /^([\s\S]*?)(?:\. Technology choices: ([\s\S]*?))?(?:\. Approving creates (\d+) tasks? that then run by themselves: ([\s\S]*))?$/.exec(text)!;
  const [, head, technologies, count, rest] = m;
  const [, title, escalation] = /^([\s\S]*?)(?: (The (?:agents|critic|author|work|[\w-]+ does not accept)\b[\s\S]*))?$/.exec(head!)!;
  const parts = [t(title!), ...(escalation ? [t(escalation)] : []), ...(technologies ? [`Choix techniques : ${technologies}`] : [])];
  if (rest !== undefined) {
    const [list, covers] = rest.split(' Approving also lets ');
    const tasks = list!.endsWith('...') ? list! : list!.replace(/\.$/, '');
    parts.push(`Approuver crée ${count} tâche${count === '1' ? '' : 's'} qui s'exécutent ensuite d'elles-mêmes : ${tasks.replace(/\) after /g, ') après ')}`);
    if (covers !== undefined) {
      const n = /^the agents run the (\d+) task/.exec(covers)?.[1];
      const which = !n ? 'ces tâches' : n === '1' ? 'la tâche qui s\'exécute comme mission d\'agent' : `les ${n} tâches qui s'exécutent comme missions d'agent`;
      parts.push(`Approuver laisse aussi les agents exécuter ${which} dans la sandbox et le budget de l'exécution, sans redemander ; les opérations destructrices, les envois et les déploiements demandent toujours`);
    }
  }
  return parts.map((p) => p.replace(/\.$/, '')).join('. ');
}

// A task status inside a sentence, as the runtime writes it (lower case).
const STATUS_FR: Readonly<Record<string, string>> = {
  draft: 'brouillon', ready: 'prête', blocked: 'bloquée', running: 'en cours', review: 'en revue', completed: 'terminée', failed: 'en échec',
  cancelled: 'annulée', rejected: 'refusée', revoked: 'révoquée', expired: 'expirée', consumed: 'utilisée', approved: 'accordée',
};
const statusFr = (s: string): string => STATUS_FR[s] ?? s;

// Sentence shapes, most specific first. `t` translates a part when it is a runtime text itself.
const RULES: readonly Rule[] = [
  [/^(.+) \(for: ([\s\S]+)\)$/, (m, t) => `${t(m[1])} (pour : ${m[2]})`],
  // The same title cut by a length limit, without its closing parenthesis: only a title of the runtime.
  [/^([^(]+) \(for: ([\s\S]+)$/, (m, t) => (t(m[1]) === m[1] ? m[0] : `${t(m[1])} (pour : ${m[2]}`)],
  [/^(.+) \(rework (\d+)\)$/, (m, t) => `${t(m[1])} (reprise ${m[2]})`],
  [/^Failed: ([\s\S]+?)\. Not retried automatically: ([\s\S]+)\.$/, (m, t) => `Échec : ${t(m[1])}. Pas de relance automatique : ${t(m[2])}.`],
  [/^Failed with a passing error \((.+)\); retried by itself \(retry (\d+) of (\d+)\)\.$/, (m) => `Échec dû à une erreur passagère (${m[1]}) ; relancée d'elle-même (relance ${m[2]} sur ${m[3]}).`],
  [/^execution timeout, after the computer slept for (\d+) min during the run$/, (m) => `délai d'exécution dépassé, après une veille de l'ordinateur de ${m[1]} min pendant l'exécution`],
  [/^the network connection was lost before the agent finished \(computer asleep or offline\)(?:, after the computer slept for (\d+) min during the run)?\. Your account and its credentials are not the cause\. The agent reported: ([\s\S]*)$/, (m) => `la connexion réseau a été perdue avant la fin du travail de l'agent (ordinateur en veille ou hors ligne)${m[1] ? `, après une veille de ${m[1]} min pendant l'exécution` : ''}. Ni votre compte ni ses identifiants ne sont en cause. L'agent a signalé : ${m[2]}`],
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
  [/^awaiting approval (apr-[\w-]+) \(decision gate ([\w.-]+)\)$/, (m) => `en attente de l'approbation ${m[1]} (étape de décision ${m[2]})`],
  [/^awaiting approval (apr-[\w-]+) \(conflicts between providers\)$/, (m) => `en attente de l'approbation ${m[1]} (désaccord entre fournisseurs)`],
  [/^awaiting approval (apr-[\w-]+) \((\S+) on ([\s\S]+)\)$/, (m) => `en attente de l'approbation ${m[1]} (${m[2]} sur ${m[3]})`],
  [/^awaiting approval (apr-[\w-]+)$/, (m) => `en attente de l'approbation ${m[1]}`],
  // A provider on the Providers page (runtime/api/server.mjs); what the provider itself said stays as it is.
  [/^Not checked yet\. Its last recorded call succeeded at (\S+)\.$/, (m) => `Pas encore vérifié. Son dernier appel enregistré a réussi le ${m[1]}.`],
  [/^The last check says: ([\s\S]+)$/, (m, t) => `La dernière vérification dit : ${t(m[1])}`],
  [/^provider unavailable: ([\s\S]+)$/, (m, t) => `fournisseur indisponible : ${t(m[1])}`],
  // The login of an agent CLI on this computer, about to end (runtime/security/provider-home.mjs).
  [/^(.+) expires in less than (\d+) minutes\. KELVYRON never passes the refresh token to an agent: refresh the login on the host(?: \((run the provider CLI once|run "([a-z0-9 -]+)")\))?, then retry\.$/,
    (m) => `la connexion « ${m[1]} » expire dans moins de ${m[2]} minutes. KELVYRON ne transmet jamais à un agent de quoi la renouveler : renouvelez la connexion sur cet ordinateur${m[4] ? ` (lancez "${m[4]}")` : m[3] ? ' (lancez une fois la commande du fournisseur)' : ''}, puis recommencez.`],
  // Whether a task can be started now, and why not (startability of the runtime).
  [/^Waiting for a human decision on approval (apr-[\w-]+) \((\S+) on ([\s\S]+)\)\.$/, (m) => `En attente de la décision d'une personne sur l'approbation ${m[1]} (${m[2]} sur ${m[3]}).`],
  [/^Waiting for approval (apr-[\w-]+), which is not found in the runtime\.$/, (m) => `En attente de l'approbation ${m[1]}, introuvable dans KELVYRON.`],
  [/^Approval (apr-[\w-]+) was granted; starting uses it\.$/, (m) => `L'approbation ${m[1]} a été accordée ; le démarrage l'utilise.`],
  [/^Approval (apr-[\w-]+) was (\w+); starting asks for a new approval\.$/, (m) => `L'approbation ${m[1]} est ${statusFr(m[2])} ; le démarrage en demande une nouvelle.`],
  [/^Already running(?: since (\S+))?(?: \((mission|execution) (\S+)\))?\. Follow it below; it cannot be started twice\.$/,
    (m) => `Déjà en cours${m[1] ? ` depuis ${m[1]}` : ''}${m[2] ? ` (${m[2] === 'mission' ? 'mission' : 'exécution'} ${m[3]})` : ''}. Suivez-la ci-dessous ; elle ne peut pas être démarrée deux fois.`],
  [/^The task is (completed|cancelled); there is nothing to start\.$/, (m) => `La tâche est ${statusFr(m[1])} ; il n'y a rien à démarrer.`],
  [/^Waiting for (a dependency|(\d+) dependencies) to complete first: ([\s\S]+)\.$/, (m, t) => `En attente de la fin ${m[2] ? `de ${m[2]} dépendances` : 'd\'une dépendance'} : ${
    m[3].replace(/"([^"]*)" \((\w+)\)/g, (_, title: string, s: string) => `« ${t(title)} » (${statusFr(s)})`).replace(/ \(missing\)/g, ' (introuvable)')}.`],
  [/^The task failed and its retry budget is used up \((\d+) attempts, (\d+) retries allowed\)\.$/, (m) => `La tâche a échoué et son budget de relances est épuisé (${m[1]} tentatives, ${m[2]} relances autorisées).`],
  [/^The last attempt failed(?: \(([\s\S]*)\))?\. Starting again returns it to READY \(attempt (\d+) of (\d+)\)\.$/, (m, t) => `La dernière tentative a échoué${m[1] ? ` (${t(m[1])})` : ''}. La relancer la remet à l'état prête (tentative ${m[2]} sur ${m[3]}).`],
  [/^The agent asked a question and waits for your answer: ([\s\S]*)$/, (m) => `L'agent a posé une question et attend votre réponse : ${m[1]}`],
  [/^The last attempt found no usable provider: ([\s\S]*)\. Starting checks the providers again\.$/, (m, t) => `La dernière tentative n'a trouvé aucun fournisseur utilisable : ${t(m[1])}. Le démarrage vérifie à nouveau les fournisseurs.`],
  [/^Blocked: ([\s\S]*)\.$/, (m, t) => `Bloquée : ${t(m[1])}.`],
  [/^Agent (\S+) is not scoped for task type (\S+)\.$/, (m) => `Le périmètre de l'agent ${m[1]} ne couvre pas les tâches de type ${m[2]}.`],
  [/^(\S+) tasks are started from the CLI\.$/, (m) => `Les tâches de type ${m[1]} se démarrent depuis le terminal.`],
  [/^(task-[\w-]+): ([\s\S]+)$/, (m, t) => `${m[1]} : ${t(m[2])}`],
  [/^cancelled by (.+)$/, (m) => `annulée par ${m[1]}`],
  // Why an approval is asked: the runtime's own sentences are translated, what a person or an agent wrote is kept.
  [/^Requester reason \(unverified\): ([\s\S]*)$/, (m, t) => `Raison du demandeur (non vérifiée) : ${t(m[1])}`],
  [/^Decision gate: ([\s\S]*)$/, (m, t) => `Point de décision : ${gateReason(m[1], t)}`],
  [/^Decided by the agents: ([\s\S]*)$/, (m) => `Décidé par les agents : ${m[1]}`],
  [/^Required to run task (task-[\w-]+): ([\s\S]*)$/, (m, t) => `Nécessaire pour exécuter la tâche ${m[1]} : ${t(m[2])}`],
  [/^Agent run of "([\s\S]*)", covered by the approval of the plan and its tasks \((\S+)\)$/, (m, t) => `Exécution par un agent de « ${t(m[1])} », couverte par l'approbation du plan et de ses tâches (${m[2]})`],
  [/^Web research for "([\s\S]*)", covered by the autonomy mandate \((\S+)\)$/, (m, t) => `Recherche sur le web pour « ${t(m[1])} », couverte par le mandat d'autonomie (${m[2]})`],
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
  // Agent and AI providers, research (runtime/adapters).
  [/^authentication status unavailable \(([\s\S]+)\)$/, (m) => `état d'authentification indisponible (${m[1]})`],
  [/^logged in \(([\s\S]+)\)$/, (m) => `connecté (${m[1]})`],
  [/^set ([A-Z][A-Z0-9_]*)$/, (m) => `définissez ${m[1]}`],
  [/^(\d+) models visible$/, (m) => `${m[1]} modèles visibles`],
  [/^(\d+) recorded sources$/, (m) => `${m[1]} sources enregistrées`],
  [/^SearXNG at (\S+)$/, (m) => `SearXNG à l'adresse ${m[1]}`],
  [/^Brave selected but (\S+) is not set$/, (m) => `Brave est choisi, mais ${m[1]} n'est pas définie`],
  [/^web fetch available \(approval per host\); search: ([\s\S]+)$/, (m, t) => `lecture web disponible (approbation par hôte) ; recherche : ${t(m[1])}`],
  [/^provider (\S+) is not registered$/, (m) => `le fournisseur ${m[1]} n'est pas enregistré`],
  [/^([\w.-]+) is not available: ([\s\S]+)$/, (m, t) => `${m[1]} n'est pas disponible : ${t(m[2])}`],
  [/^([\w.-]+) cannot execute missions$/, (m) => `${m[1]} ne peut pas exécuter de missions`],
  [/^([\w.-]+) is not authenticated: ([\s\S]+)$/, (m, t) => `${m[1]} n'est pas authentifié : ${t(m[2])}`],
  [/^([\w.-]+) does not support session continuation$/, (m) => `${m[1]} ne permet pas de continuer une session`],
  [/^another mission is active for this task \((.+)\)$/, (m, t) => `une autre mission est active pour cette tâche (${t(m[1])})`],
  [/^reassigned to (.+)$/, (m) => `réassignée à ${m[1]}`],
  // Discovery capabilities (runtime/discovery/capabilities.mjs).
  [/^Test execution \((.+)\)$/, (m) => `Exécution des tests (${m[1]})`],
  [/^CI\/CD definitions \((.+)\)$/, (m) => `Définitions CI/CD (${m[1]})`],
  [/^Deployment configuration \((.+)\)$/, (m) => `Configuration de déploiement (${m[1]})`],
  [/^AI model access via (\S+)$/, (m) => `Accès aux modèles d'IA via ${m[1]}`],
  [/^Agent execution via (\S+)$/, (m) => `Exécution d'agents via ${m[1]}`],
  [/^never started: replaced by mission (\S+)$/, (m) => `jamais démarrée : remplacée par la mission ${m[1]}`],
  [/^the agent (?:stopped with exit code (-?\d+)|was stopped by (\w+)) before giving its result(?:: ([\s\S]+)| \(it wrote no error message\))$/,
    (m) => `l'agent ${m[1] === undefined ? `a été arrêté par ${m[2]}` : `s'est arrêté avec le code de sortie ${m[1]}`} avant de donner son résultat${m[3] === undefined ? ' (il n\'a écrit aucun message d\'erreur)' : ` : ${m[3]}`}`],
  [/^exit (-?\d+|null)$/, (m) => `code de sortie ${m[1]}`],
  // Orchestrator: results, reviews, analysis routing (runtime/core/orchestrator/orchestrator.mjs).
  // Review of a task by a person (runtime/core/orchestrator/task-review.mjs, runtime/api/web-layer.mjs).
  [/^sent back by a person \((\d+)\): ([\s\S]+)$/, (m) => `renvoyé par une personne (${m[1]}) : ${m[2]}`],
  [/^With the separate approver identity, a result is accepted in a terminal: (.+?)\.?$/, (m) => `Avec l'identité d'approbation séparée, un résultat s'accepte dans un terminal : ${m[1]}.`],
  [/^Mandatory checks failed \((.+)\)\. Send the work back, or accept a documented exception in a terminal\.$/, (m) => `Des vérifications obligatoires ont échoué (${m[1]}). Renvoyez le travail, ou acceptez une exception justifiée dans un terminal.`],
  [/^executable configuration changed \(([\s\S]+)\): requires human review: kelvyron task review <id> --accept\|--reject$/,
    (m) => `configuration exécutable modifiée (${m[1]}) : demande une revue humaine : kelvyron task review <id> --accept|--reject`],
  [/^agents review (accepted|rejected): ([\s\S]*)$/, (m) => `revue des agents ${m[1] === 'accepted' ? 'acceptée' : 'refusée'} : ${m[2]}`],
  [/^human review (accepted|rejected)(?:: ([\s\S]*))?$/, (m) => `revue humaine ${m[1] === 'accepted' ? 'acceptée' : 'refusée'}${m[2] === undefined ? '' : ` : ${m[2]}`}`],
  [/^documented exception: ([\s\S]*)$/, (m) => `exception documentée : ${m[1]}`],
  [/^Classified as (\S+) \(confidence (\S+)\); (\d+) files scanned\.$/, (m) => `Classé comme ${m[1]} (confiance ${m[2]}) ; ${m[3]} fichiers analysés.`],
  [/^Approved by the agents \(mandate (\S+) of (.+)\) via (\S+) \((\S+)\)$/, (m) => `Approuvé par les agents (mandat ${m[1]} de ${m[2]}) via ${m[3]} (${m[4]})`],
  [/^Approved by (.+) via (\S+) \((\S+)\)$/, (m) => `Approuvé par ${m[1]} via ${m[2]} (${m[3]})`],
  [/^Created (\d+) tasks? from the approved breakdown \((\S+)\), then a final (?:human )?acceptance gate \((\S+)\)\.$/,
    (m) => `${m[1] === '1' ? '1 tâche créée' : `${m[1]} tâches créées`} à partir du découpage approuvé (${m[2]}), puis une dernière étape d'acceptation (${m[3]}).`],
  [/^Agent runs not covered by the decision: each asks for its own approval \(([\s\S]+)\)\.$/,
    (m, t) => `Exécutions d'agents non couvertes par la décision : chacune demande sa propre approbation (${t(m[1])}).`],
  [/^Agent runs covered by the autonomy mandate (\S+): (\d+) tasks? may run in the sandbox without asking, as long as it is valid\.$/,
    (m) => `Exécutions d'agents couvertes par le mandat d'autonomie ${m[1]} : ${m[2] === '1' ? '1 tâche peut' : `${m[2]} tâches peuvent`} s'exécuter dans la sandbox sans demander, tant qu'il est valable.`],
  [/^Agent runs covered by the decision (\S+): (\d+) tasks? may run in the sandbox without asking again\.$/,
    (m) => `Exécutions d'agents couvertes par la décision ${m[1]} : ${m[2] === '1' ? '1 tâche peut' : `${m[2]} tâches peuvent`} s'exécuter dans la sandbox sans redemander.`],
  [/^reviewer \((.+?)\) requested changes$/, (m) => `le relecteur (${m[1]}) a demandé des modifications`],
  [/^reviewer \((.+?)\) gave no explicit APPROVE verdict \(([\s\S]*)\)$/, (m) => `le relecteur (${m[1]}) n'a pas donné de verdict APPROVE explicite (${m[2] === 'none' ? 'aucun' : m[2]})`],
  [/^implementation and review both by (.+): not an independent review$/, (m) => `implémentation et revue toutes deux par ${m[1]} : pas une revue indépendante`],
  [/^Resolve (\d+) conflict\(s\) between (.+?) and (.+?): ([\s\S]+)$/, (m) => `Résoudre ${m[1]} désaccord(s) entre ${m[2]} et ${m[3]} : ${m[4]}`],
  [/^(\d+) conflict\(s\) between implementation \((.+?)\) and review \((.+?)\); escalated to the human owner$/,
    (m) => `${m[1]} désaccord(s) entre l'implémentation (${m[2]}) et la revue (${m[3]}) ; remonté(s) au responsable humain`],
  [/^(\d+) conflict\(s\) between (.+?) and (.+)$/, (m) => `${m[1]} désaccord(s) entre ${m[2]} et ${m[3]}`],
  [/^Implementation \((.+?)\) and independent review \((.+?)\) agree$/, (m) => `L'implémentation (${m[1]}) et la revue indépendante (${m[2]}) concordent`],
  [/^conflicts rejected by a human \((\S+)\)$/, (m) => `désaccords refusés par une personne (${m[1]})`],
  [/^Quality gates: (\S+)$/, (m) => `Contrôles qualité : ${m[1]}`],
  [/^(\S+) tasks are executed by the AI provider layer only$/, (m) => `les tâches ${m[1]} sont exécutées uniquement par la couche des fournisseurs d'IA`],
  [/^an AI provider with an API key is configured \((.+)\)$/, (m) => `un fournisseur d'IA avec une clé d'API est configuré (${m[1]})`],
  [/^providers\.ai\.useAgentsForAnalysis is "always" but no agent provider can run it: ([\s\S]+)$/,
    (m, t) => `providers.ai.useAgentsForAnalysis vaut "always" mais aucun fournisseur d'agent ne peut l'exécuter : ${t(m[1])}`],
  [/^providers\.ai\.useAgentsForAnalysis is "always"; (\S+) is available and authenticated$/, (m) => `providers.ai.useAgentsForAnalysis vaut "always" ; ${m[1]} est disponible et authentifié`],
  [/^no AI provider with an API key is configured(?: \(local model provider only: (.+?)\))?: an available, authenticated agent provider is preferred \(read-only mission\)$/,
    (m) => `aucun fournisseur d'IA avec une clé d'API n'est configuré${m[1] ? ` (fournisseur de modèle local uniquement : ${m[1]})` : ''} : un fournisseur d'agent disponible et authentifié est préféré (mission en lecture seule)`],
  [/^no AI provider with an API key is configured(?: \(local model provider only: (.+?)\))?; (\S+) is available and authenticated, so it runs as a read-only sandbox mission$/,
    (m) => `aucun fournisseur d'IA avec une clé d'API n'est configuré${m[1] ? ` (fournisseur de modèle local uniquement : ${m[1]})` : ''} ; ${m[2]} est disponible et authentifié, il s'exécute donc comme une mission en lecture seule dans la sandbox`],
  [/^no AI provider with an API key and no usable agent provider \(([\s\S]*)\); trying the local model provider \((.+)\)$/,
    (m, t) => `aucun fournisseur d'IA avec une clé d'API et aucun fournisseur d'agent utilisable (${t(m[1])}) ; essai du fournisseur de modèle local (${m[2]})`],
  [/^no AI provider with an API key and no usable agent provider \(([\s\S]*)\); trying the configured AI providers$/,
    (m, t) => `aucun fournisseur d'IA avec une clé d'API et aucun fournisseur d'agent utilisable (${t(m[1])}) ; essai des fournisseurs d'IA configurés`],
  [/^read-only mission (\S+) cancelled$/, (m) => `mission en lecture seule ${m[1]} annulée`],
  [/^mission (\S+) ([A-Z_]+): ([\s\S]*)$/, (m, t) => `mission ${m[1]} ${m[2]} : ${t(m[3])}`],
  [/^Answer to the question of mission (\S+)( from the web console)?$/, (m) => `Réponse à la question de la mission ${m[1]}${m[2] ? ' depuis la console web' : ''}`],
  [/^Follow-up message to mission (\S+) from the web console$/, (m) => `Message de suite à la mission ${m[1]} depuis la console web`],
  // Autonomy: mandate, deliberation and rework (runtime/core/orchestrator/autonomy.mjs).
  [/^(The agents may run the tasks of this objective [\s\S]+ You are asked whenever they do not agree\.) Budget: \$(\S+)\.$/, (m, t) => `${t(m[1])} Budget : ${m[2]} $.`],
  [/^Agents decide for (\S+)$/, (m) => `Les agents décident pour ${m[1]}`],
  [/^Covered by (the autonomy mandate|the approval of the plan and its tasks) \((\S+)\): ([\s\S]*)$/,
    (m, t) => `Couvert par ${m[1] === 'the autonomy mandate' ? 'le mandat d\'autonomie' : 'l\'approbation du plan et de ses tâches'} (${m[2]}) : ${t(m[3])}`],
  [/^Revised: ([\s\S]*)$/, (m) => `Révisé : ${m[1]}`],
  [/^changes requested: ([\s\S]*)$/, (m) => `modifications demandées : ${m[1]}`],
  [/^The critic could not review \(([\s\S]*)\): you decide\.$/, (m, t) => `Le critique n'a pas pu faire la revue (${t(m[1])}) : vous décidez.`],
  [/^The agents agree on the plan( and its tasks)? \(([\w-]+): ([\s\S]*)\)\. The technology choices are yours to approve: ([\s\S]*)\.$/,
    (m) => `Les agents sont d'accord sur le plan${m[1] ? ' et ses tâches' : ''} (${m[2]} : ${m[3]}). Les choix technologiques sont à vous d'approuver : ${m[4]}.`],
  [/^The ([\w-]+) does not accept the delivered work(?: \(after (\d+) reworks?\)| (\(it named no task to redo\)))?: ([\s\S]*)$/,
    (m) => `L'agent ${m[1]} n'accepte pas le travail livré${m[2] ? ` (après ${m[2]} reprise${m[2] === '1' ? '' : 's'})` : m[3] ? ' (il n\'a nommé aucune tâche à refaire)' : ''} : ${m[4]}`],
  [/^The agents did not agree after (\d+) revisions?, and the last objection has no answer \(the plan has not changed since it\)\. ([\w-]+): ([\s\S]*)$/,
    (m) => `Les agents ne sont pas d'accord après ${m[1]} révision${m[1] === '1' ? '' : 's'}, et la dernière objection est restée sans réponse (le plan n'a pas changé depuis). ${m[2]} : ${m[3].replace(' Issues: ', ' Points soulevés : ')}`],
  [/^The agents did not agree after (\d+) revisions?\. ([\w-]+): ([\s\S]*) Author \((project-manager|tech-lead)\): ([\s\S]*)$/,
    (m, t) => `Les agents ne sont pas d'accord après ${m[1]} révision${m[1] === '1' ? '' : 's'}. ${m[2]} : ${m[3]} Auteur (${m[4]}) : ${t(m[5])}`],
  [/^The author could not revise the plan \(([\s\S]*?)\)\. Critic: ([\s\S]*)$/, (m) => `L'auteur n'a pas pu réviser le plan (${m[1]}). Critique : ${m[2]}`],
  [/^Sent back by (.+?): ([\s\S]+)\. The agents redo (it|them) with the comment, then the work is accepted again\.$/,
    (m) => `Renvoyé par ${m[1]} : ${m[2]}. Les agents ${m[3] === 'it' ? 'la' : 'les'} refont avec le commentaire, puis le travail est de nouveau soumis à l'acceptation.`],
  [/^Sent back for rework \((\d+) of (\d+)\): ([\s\S]+)\. The agents redo (it|them), then the work is reviewed again\.$/,
    (m) => `Renvoyé pour reprise (${m[1]} sur ${m[2]}) : ${m[3]}. Les agents ${m[4] === 'it' ? 'la' : 'les'} refont, puis le travail est de nouveau revu.`],
  [/^sent back by (.+?) for rework \((\d+)\); the acceptance follows in (\S+)$/, (m) => `renvoyé par ${m[1]} pour reprise (${m[2]}) ; l'acceptation suit dans ${m[3]}`],
  [/^sent back to the agents for rework \((\d+)\); the acceptance follows in (\S+)$/, (m) => `renvoyé aux agents pour reprise (${m[1]}) ; l'acceptation suit dans ${m[2]}`],
  [/^The work could not be sent back for rework \(([\s\S]*?)\)\. The ([\w-]+): ([\s\S]*)$/, (m) => `Le travail n'a pas pu être renvoyé pour reprise (${m[1]}). L'agent ${m[2]} : ${m[3]}`],
  [/^([\s\S]*?)\n\nRework (\d+): the person who accepts the work \((.+?)\) sent it back\.\n([\s\S]*)\nThe previous result is in the context \(task (\S+)\): keep what is right, fix what is listed\.$/,
    (m, t) => `${t(m[1])}\n\nReprise ${m[2]} : la personne qui accepte le travail (${m[3]}) l'a renvoyé.\n${m[4]}\nLe résultat précédent est dans le contexte (tâche ${m[5]}) : gardez ce qui est juste, corrigez ce qui est listé.`],
  [/^([\s\S]*?)\n\nRework (\d+) of (\d+): the ([\w-]+) did not accept the delivered work\.\n([\s\S]*)\nThe previous result is in the context \(task (\S+)\): keep what is right, fix what is listed\.$/,
    (m, t) => `${t(m[1])}\n\nReprise ${m[2]} sur ${m[3]} : l'agent ${m[4]} n'a pas accepté le travail livré.\n${m[5]}\nLe résultat précédent est dans le contexte (tâche ${m[6]}) : gardez ce qui est juste, corrigez ce qui est listé.`],
  // Scheduling and recovery (runtime/core/parallelism, recovery).
  [/^provider (\S+) limit$/, (m) => `limite du fournisseur ${m[1]}`],
  [/^conflicts with (\S+): ([\s\S]+)$/, (m, t) => `en conflit avec ${m[1]} : ${t(m[2])}`],
  [/^interrupted before execution \(was (\S+)\)$/, (m) => `interrompue avant l'exécution (état précédent : ${m[1]})`],
  // Sandbox, approvals, audit, self-test (runtime/security).
  [/^bubblewrap not found at (.+)$/, (m) => `bubblewrap introuvable à ${m[1]}`],
  [/^sandbox did not start: ([\s\S]+)$/, (m, t) => `la sandbox n'a pas démarré : ${t(m[1])}`],
  [/^sandbox self-test failed: ([\s\S]+)$/, (m) => `l'autotest de la sandbox a échoué : ${m[1]}`],
  [/^all (\d+) boundary probes denied$/, (m) => `les ${m[1]} sondes de frontière sont toutes refusées`],
  [/^self-test error: ([\s\S]+)$/, (m) => `erreur de l'autotest : ${m[1]}`],
  [/^security\.sandbox\.bwrapPath must be an absolute, normalized path \(got ([\s\S]*)\)$/, (m) => `security.sandbox.bwrapPath doit être un chemin absolu et normalisé (reçu : ${m[1]})`],
  [/^security\.sandbox\.bwrapPath (.+) (does not exist|is a symbolic link; refusing|is not a regular file|is not owned by root|is writable by group or other|is setuid or setgid; the dedicated copy must not be|is not executable by this user \(group membership\?\))$/,
    (m) => `security.sandbox.bwrapPath ${m[1]} ${BWRAP_FR[m[2]]}`],
  [/^cannot inspect (.+)$/, (m) => `impossible d'inspecter ${m[1]}`],
  [/^(.+) \(ancestor of security\.sandbox\.bwrapPath\) is not a plain directory$/, (m) => `${m[1]} (parent de security.sandbox.bwrapPath) n'est pas un dossier ordinaire`],
  [/^(.+) \(ancestor of security\.sandbox\.bwrapPath\) must be owned by root and not writable by group or other$/,
    (m) => `${m[1]} (parent de security.sandbox.bwrapPath) doit appartenir à root et ne pas être modifiable par le groupe ou les autres`],
  [/^dedicated bubblewrap (.+)$/, (m) => `bubblewrap dédié ${m[1]}`],
  [/^nested sandbox probe (failed|error): ([\s\S]+)$/, (m) => `${m[1] === 'failed' ? 'échec' : 'erreur'} de la sonde de sandbox imbriquée : ${m[2]}`],
  [/^([a-z][\w.-]*) is ([A-Z_]+) and needs no approval$/, (m) => `${m[1]} est de classe ${m[2]} et ne demande pas d'approbation`],
  [/^\[requested by agent mission (\S+)\] ([\s\S]*)$/, (m) => `[demandée par la mission d'agent ${m[1]}] ${m[2]}`],
  [/^parent (\S+) revoked$/, (m) => `parent ${m[1]} révoqué`],
  [/^more unsigned entries \((\d+)\) than the legacy entries recorded when signing started \((\d+)\)$/,
    (m) => `plus d'entrées non signées (${m[1]}) que d'entrées anciennes enregistrées au début de la signature (${m[2]})`],
  [/^no valid approval for (\S+) on (.+) \((\S+)\)$/, (m) => `aucune approbation valide pour ${m[1]} sur ${m[2]} (${m[3]})`],
  [/^approved by (.+)$/, (m) => `approuvée par ${m[1]}`],
  [/^missed a change: (modified=\S+ added=\S+ sensitive=\S+)$/, (m) => `changement manqué : ${m[1]}`],
  [/^check error: ([\s\S]+)$/, (m) => `erreur de vérification : ${m[1]}`],
  [/^cannot read the record \((.+)\)$/, (m) => `impossible de lire l'enregistrement (${m[1]})`],
  // API error messages with variable parts (runtime/api/server.mjs, web-layer.mjs).
  [/^The request headers are larger than (\d+) KiB\. In a browser these are mostly cookies: on localhost every port shares them, so the cookies of other local apps come with each request\. Delete the localhost cookies of the other apps \(browser settings, site data for localhost\), then reload\.$/,
    (m) => `Les en-têtes de la requête dépassent ${m[1]} Kio. Dans un navigateur, ce sont surtout des cookies : sur localhost, tous les ports les partagent, donc les cookies des autres applications locales accompagnent chaque requête. Supprimez les cookies localhost des autres applications (réglages du navigateur, données de site pour localhost), puis rechargez.`],
  [/^(The (?:answer|comment|message|note|objective|reason)) must be text\.$/, (m) => `${WHAT_FR[m[1]]} doit être du texte.`],
  [/^(The (?:answer|comment|message|note|objective|reason)) must be (\d+) to (\d+) characters\.$/, (m) => `${WHAT_FR[m[1]]} doit contenir de ${m[2]} à ${m[3]} caractères.`],
  [/^(The (?:answer|comment|message|note|objective|reason)) contains control or invisible formatting characters; refused\.$/,
    (m) => `${WHAT_FR[m[1]]} contient des caractères de contrôle ou de mise en forme invisibles ; texte refusé.`],
  [/^Request bodies are limited to (\d+) bytes\.$/, (m) => `Les corps de requête sont limités à ${m[1]} octets.`],
  [/^language must be one of (.+), or null\.$/, (m) => `language doit valoir l'une de ces valeurs : ${m[1]}, ou null.`],
  [/^(expiresInMinutes|maxUses) must be an integer from 1 to (\d+)\.$/, (m) => `${m[1]} doit être un entier de 1 à ${m[2]}.`],
  [/^This approval is (\S+); only a pending or approved request can be revoked\.$/, (m) => `Cette approbation est ${m[1]} ; seule une demande en attente ou approuvée peut être révoquée.`],
  [/^This approval is (\S+); it was already decided\.$/, (m) => `Cette approbation est ${m[1]} ; elle a déjà été décidée.`],
  [/^Passkey confirmation refused: ([\s\S]+)\. Nothing was (decided|approved|created|changed|accepted)\.$/,
    (m, t) => `Confirmation par clé d'accès refusée : ${t(m[1])}. Rien n'a été ${NOTHING_FR[m[2]]}.`],
  [/^Passkey refused: ([\s\S]+)\.$/, (m, t) => `Clé d'accès refusée : ${t(m[1])}.`],
  [/^ids must list 1 to (\d+) distinct approval ids\.$/, (m) => `ids doit lister de 1 à ${m[1]} identifiants d'approbation distincts.`],
  [/^(\S+) is DESTRUCTIVE: destructive requests are approved one by one\.$/, (m) => `${m[1]} est de classe DESTRUCTIVE : les demandes destructives sont approuvées une par une.`],
  [/^At most (\d+) tasks or missions can be started from the web UI at once\.$/, (m) => `Au plus ${m[1]} tâches ou missions peuvent être démarrées à la fois depuis l'interface web.`],
  [/^At most (\d+) missions can be started from the web UI at once\.$/, (m) => `Au plus ${m[1]} missions peuvent être démarrées à la fois depuis l'interface web.`],
  [/^At most (\d+) event streams at once\.$/, (m) => `Au plus ${m[1]} flux d'événements à la fois.`],
  [/^Version (\d+) is already approved\.$/, (m) => `La version ${m[1]} est déjà approuvée.`],
  [/^This server runs inside an agent session \((\S+) is set\): provider configuration cannot be changed from it\.$/,
    (m) => `Ce serveur tourne dans une session d'agent (${m[1]} est définie) : la configuration des fournisseurs ne peut pas y être changée.`],
  [/^This server runs inside an agent session \((\S+) is set\): run "kelvyron doctor" in a terminal\.$/,
    (m) => `Ce serveur tourne dans une session d'agent (${m[1]} est définie) : lancez "kelvyron doctor" dans un terminal.`],
  [/^This execution is (\S+); only a running execution can be cancelled\.$/, (m) => `Cette exécution est ${m[1]} ; seule une exécution en cours peut être annulée.`],
  [/^The (\S+) approval for this task is needed first\. Decide it on the Approvals page, then start again\.$/,
    (m) => `L'approbation ${m[1]} de cette tâche est d'abord nécessaire. Décidez-la sur la page Approbations, puis relancez.`],
  // The record of a decision, and the criterion of a task that has none of its own: only around a
  // title of the runtime (a text written by a person or an agent stays as written).
  [/^(.+): approved( by the agents)?$/, (m, t) => (t(m[1]) === m[1] ? m[0] : `${t(m[1])} : approuvé${m[2] ? ' par les agents' : ''}`)],
  [/^Objective satisfied: ([\s\S]+)$/, (m, t) => `Objectif atteint : ${t(m[1])}`],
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
