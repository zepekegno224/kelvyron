// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// French of the errors the interface writes itself: services/api, services/auth and services/demo.
// Key: the English message exactly as thrown; value: its French translation (no em dash). Messages
// with a variable part are the sentence shapes of src/i18n/errors.ts.
const fr: Record<string, string> = {
  // Titles (describeError).
  '{title}: {message}': '{title} : {message}',
  'Runtime API unavailable': 'KELVYRON est indisponible',
  'Session expired or missing': 'Session expirée ou absente',
  'Permission denied': 'Accès refusé',
  'Runtime returned an error': 'KELVYRON a signalé une erreur',
  'Not available': 'Non disponible',
  'Unexpected error': 'Erreur inattendue',

  // The server did not answer, or answered something else.
  'No KELVYRON runtime API answered. Check that the server is running ("kelvyron serve"), then retry.': 'KELVYRON n\'a pas répondu. Vérifier que le serveur est lancé ("kelvyron serve"), puis réessayer.',
  'No KELVYRON runtime API answered.': 'KELVYRON n\'a pas répondu.',
  'The runtime did not confirm the request. Reload the page to see whether it was applied.': 'KELVYRON n\'a pas confirmé la demande. Actualiser la page pour voir si elle a été prise en compte.',
  'The runtime has no such record.': 'KELVYRON ne trouve pas cet élément.',
  'The runtime refused to serve this content because it is not text.': 'KELVYRON n\'affiche pas ce contenu, car ce n\'est pas du texte.',
  'The runtime returned an invalid JSON payload.': 'La réponse de KELVYRON est illisible.',
  'The runtime returned an invalid decision confirmation.': 'La confirmation de décision renvoyée par KELVYRON n\'est pas valide.',
  'The runtime returned an invalid change confirmation.': 'La confirmation de modification renvoyée par KELVYRON n\'est pas valide.',
  'The runtime returned an unexpected answer for the new objective.': 'La réponse de KELVYRON pour le nouvel objectif est inattendue.',
  'The runtime returned an unexpected workflow answer.': 'La réponse de KELVYRON pour ce workflow est inattendue.',
  'The runtime returned an unexpected export answer.': 'La réponse de KELVYRON pour cet export est inattendue.',
  'The runtime returned an unexpected self-test answer.': 'La réponse de KELVYRON pour l\'autotest est inattendue.',
  'The runtime did not answer with the exported file.': 'KELVYRON n\'a pas renvoyé le fichier exporté.',
  'The cursor is invalid. Reload the list from the first page.': 'La suite de la liste n\'est plus valable. Recharger la liste depuis la première page.',
  'This project is no longer known to the runtime: showing the project it serves.': 'KELVYRON ne connaît plus ce projet : affichage du projet qu\'il sert.',

  // The session.
  'Your session is missing or expired. Sign in again through the runtime.': 'La session est absente ou expirée. Se reconnecter.',
  'The runtime refused this request for your session.': 'KELVYRON a refusé cette demande pour cette session.',
  'Sign in with a passkey first: the read-only access used for viewing cannot act.': 'Se connecter d\'abord avec une clé d\'accès : l\'accès en lecture seule ne permet pas d\'agir.',

  // What the runtime does not accept over HTTP.
  'The runtime does not accept approval decisions over HTTP. Use the trusted CLI channel.': 'KELVYRON n\'accepte pas de décision d\'approbation depuis la page. Utiliser le terminal.',
  'The runtime does not accept settings changes over HTTP. Use the CLI.': 'KELVYRON n\'accepte pas de modification des réglages depuis la page. Utiliser le terminal.',

  // Checks made before anything is sent.
  'Invalid project id.': 'Identifiant de projet invalide.',
  'Invalid approval id.': 'Identifiant d\'approbation invalide.',
  'Invalid workflow run id.': 'Identifiant d\'exécution de workflow invalide.',
  'Invalid format.': 'Format invalide.',
  'A reason between 3 and 500 characters is required.': 'Une raison de 3 à 500 caractères est requise.',
  'The reason contains control or invisible formatting characters.': 'La raison contient des caractères de contrôle ou de mise en forme invisibles.',
  'A mandate is granted for 7 days, once.': 'Un mandat est accordé pour 7 jours, une seule fois.',
  'The grant lifetime must be 1 to 1440 minutes.': 'La durée de l\'autorisation doit être de 1 à 1440 minutes.',
  'The number of uses must be 1 to 10.': 'Le nombre d\'utilisations doit être de 1 à 10.',
  'Choose 1 to 20 valid approval requests.': 'Choisir de 1 à 20 demandes d\'approbation valides.',
  'An answer of 1 to 4000 characters is required.': 'Une réponse de 1 à 4000 caractères est requise.',
  'The answer contains control or invisible formatting characters.': 'La réponse contient des caractères de contrôle ou de mise en forme invisibles.',
  'A comment of 3 to 4000 characters is required.': 'Un commentaire de 3 à 4000 caractères est requis.',
  'The comment contains control or invisible formatting characters.': 'Le commentaire contient des caractères de contrôle ou de mise en forme invisibles.',
  'The objective must be 3 to 2000 characters.': 'L\'objectif doit faire de 3 à 2000 caractères.',
  'The objective contains control or invisible formatting characters.': 'L\'objectif contient des caractères de contrôle ou de mise en forme invisibles.',
  'The budget must be above 0 and at most 10000 USD.': 'Le budget doit être supérieur à 0 et d\'au plus 10000 USD.',
  'Say what to change, in 3 to 4000 characters.': 'Dire ce qu\'il faut changer, en 3 à 4000 caractères.',
  'Choose 1 to 12 delivered tasks to redo.': 'Choisir de 1 à 12 tâches livrées à refaire.',
  'A message of 1 to 4000 characters is required.': 'Un message de 1 à 4000 caractères est requis.',
  'The message contains control or invisible formatting characters.': 'Le message contient des caractères de contrôle ou de mise en forme invisibles.',
  'The note is at most 500 characters.': 'La note fait au plus 500 caractères.',
  'The note contains control or invisible formatting characters.': 'La note contient des caractères de contrôle ou de mise en forme invisibles.',
  'Dates are YYYY-MM-DD.': 'Les dates s\'écrivent AAAA-MM-JJ.',
  'Change 1 to 12 settings at a time.': 'Modifier de 1 à 12 réglages à la fois.',
  'Change at most 12 settings and 40 agents at a time.': 'Modifier au plus 12 réglages et 40 agents à la fois.',
  'Nothing to change.': 'Rien à modifier.',
  'This provider has no key managed from the web UI.': 'La clé de ce fournisseur ne se gère pas depuis la page.',
  'A key is 8 to 512 characters: letters, digits and . _ ~ + / = : - only.': 'Une clé fait de 8 à 512 caractères : uniquement des lettres, des chiffres et . _ ~ + / = : -',

  // What a passkey is about to sign.
  'The confirmation prepared by the runtime does not match your decision. Nothing was signed or sent.': 'La confirmation préparée par KELVYRON ne correspond pas à votre décision. Rien n\'a été signé ni envoyé.',
  'The confirmation prepared by the runtime does not match your selection. Nothing was signed or sent.': 'La confirmation préparée par KELVYRON ne correspond pas à votre sélection. Rien n\'a été signé ni envoyé.',
  'The confirmation prepared by the runtime does not match your objective. Nothing was signed or sent.': 'La confirmation préparée par KELVYRON ne correspond pas à votre objectif. Rien n\'a été signé ni envoyé.',
  'The confirmation prepared by the runtime does not match your change. Nothing was signed or sent.': 'La confirmation préparée par KELVYRON ne correspond pas à votre modification. Rien n\'a été signé ni envoyé.',
  'The confirmation prepared by the runtime does not match this version. Nothing was signed or sent.': 'La confirmation préparée par KELVYRON ne correspond pas à cette version. Rien n\'a été signé ni envoyé.',
  'The result changed since this page read it, or the confirmation does not match it. Nothing was signed or sent; read the result again.': 'Le résultat a changé depuis son affichage, ou la confirmation n\'y correspond pas. Rien n\'a été signé ni envoyé ; relire le résultat.',

  // Exported files.
  'The file is no longer there. Export it again: kelvyron deliverable export.': 'Le fichier n\'est plus là. L\'exporter à nouveau : kelvyron deliverable export.',
  'The file changed after it was exported, so it is not served. Export it again: kelvyron deliverable export.': 'Le fichier a changé après son export, il n\'est donc pas servi. L\'exporter à nouveau : kelvyron deliverable export.',

  // Passkeys in the browser (services/auth/webauthn.ts).
  'The passkey prompt was cancelled or timed out. Nothing was sent.': 'La demande de clé d\'accès a été annulée ou a expiré. Rien n\'a été envoyé.',
  'This passkey is already enrolled.': 'Cette clé d\'accès est déjà enregistrée.',
  'The browser refused the passkey for this address. Open the web UI at http://localhost (not 127.0.0.1).': 'Le navigateur a refusé la clé d\'accès pour cette adresse. Ouvrir la page avec http://localhost (et non 127.0.0.1).',
  'The passkey operation failed in the browser. Nothing was sent.': 'L\'opération avec la clé d\'accès a échoué dans le navigateur. Rien n\'a été envoyé.',
  'This browser does not support passkeys (WebAuthn).': 'Ce navigateur ne prend pas en charge les clés d\'accès (WebAuthn).',

  // Views an older runtime does not serve (BackendGapError).
  'Task runs': 'Exécutions des tâches',
  'Mission detail': 'Détail de la mission',
  'Provider configuration': 'Configuration des fournisseurs',
  'The workflow definition': 'La définition du workflow',
  'Mission logs': 'Journaux de la mission',
  'The deliverables index': 'La liste des livrables',
  'Deliverable history': 'Historique du livrable',
  'Deliverable content': 'Contenu du livrable',

  // Demonstration mode: what it refuses, inside "Demo mode cannot ...".
  'Demo mode cannot decide approvals. Nothing was approved or rejected.': 'Le mode démonstration ne peut pas décider des approbations. Rien n\'a été approuvé ni refusé.',
  'Demo mode cannot decide approvals. Nothing was approved.': 'Le mode démonstration ne peut pas décider des approbations. Rien n\'a été approuvé.',
  'This task is not in the demonstration data.': 'Cette tâche n\'est pas dans les données de démonstration.',
  'This mission is not in the demonstration data.': 'Cette mission n\'est pas dans les données de démonstration.',
  'This workflow definition is not in the demonstration data.': 'Cette définition de workflow n\'est pas dans les données de démonstration.',
  'No log for this mission in the demonstration data.': 'Aucun journal pour cette mission dans les données de démonstration.',
  'This deliverable is not in the demonstration data.': 'Ce livrable n\'est pas dans les données de démonstration.',
  'The demonstration data has no exported files.': 'Les données de démonstration n\'ont aucun fichier exporté.',
  'answer agent questions': 'répondre aux questions des agents',
  'approve deliverables': 'approuver des livrables',
  'cancel missions': 'annuler des missions',
  'cancel runs': 'annuler des exécutions',
  'change provider keys or settings': 'modifier les clés ou les réglages des fournisseurs',
  'change settings': 'modifier les réglages',
  'check the folder': 'vérifier le dossier',
  'check the logins': 'vérifier les connexions',
  'check the providers': 'vérifier les fournisseurs',
  'enroll a passkey': 'enregistrer une clé d\'accès',
  'generate documents': 'générer des documents',
  'message agents': 'envoyer un message aux agents',
  'read the changed files': 'lire les fichiers modifiés',
  'review tasks': 'relire des tâches',
  'run the self-test': 'lancer l\'autotest',
  'run workflows': 'lancer des workflows',
  'send a plan back': 'renvoyer un plan',
  'sign in': 'ouvrir une session',
  'start missions': 'démarrer des missions',
  'start objectives': 'lancer des objectifs',
  'stop workflows': 'arrêter des workflows',
  'unlock the passkey store': 'déverrouiller les clés d\'accès',
};
export default fr;
