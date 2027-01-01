// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Small texts that were wrong, or still in English, on the pages read during real trials.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '../src/i18n';
import { runtimeText } from '../src/i18n/runtime';
import { stillChecking } from '../src/utils/access';
import { taskKind } from '../src/utils/status';
import { mapTaskDetail } from '../src/services/api/mappers';

afterEach(() => setLanguageForTests('en'));

describe('while a page loads', () => {
  it('a missing answer is not an unavailable runtime', () => {
    expect(stillChecking({ status: 'loading' }, { status: 'success' })).toMatch(/Checking/);
    expect(stillChecking({ status: 'success' }, { status: 'loading' })).toMatch(/Checking/);
    expect(stillChecking({ status: 'error' }, { status: 'success' })).toBeNull();
    expect(stillChecking({ status: 'success' }, { status: 'success' })).toBeNull();
  });
});

describe('texts of the runtime in French', () => {
  const fr = (s: string) => { setLanguageForTests('fr'); return runtimeText(s); };
  it('says what a waiting decision step waits for', () => {
    expect(fr('awaiting approval apr-mybd6c71-0bf1b58a (decision gate plan-and-tasks-approval)')).toBe("en attente de l'approbation apr-mybd6c71-0bf1b58a (étape de décision plan-and-tasks-approval)");
    expect(fr('Waiting for a human decision on approval apr-1 (agent.execute on task:task-1).')).toBe("En attente de la décision d'une personne sur l'approbation apr-1 (agent.execute sur task:task-1).");
  });
  it('says why the second agent could not review, and why a task became ready', () => {
    expect(fr('The critic could not review (Codex access token expires in less than 10 minutes. KELVYRON never passes the refresh token to an agent: refresh the login on the host, then retry.): you decide.'))
      .toBe('Le critique n\'a pas pu faire la revue (la connexion « Codex access token » expire dans moins de 10 minutes. KELVYRON ne transmet jamais à un agent de quoi la renouveler : renouvelez la connexion sur cet ordinateur, puis recommencez.) : vous décidez.');
    expect(fr('dependencies satisfied')).toBe('dépendances terminées');
    expect(fr('claimed')).toBe('prise en charge');
  });
  it('names the tasks a task waits for', () => {
    expect(fr('Waiting for 2 dependencies to complete first: "Create the approved tasks" (blocked), task-x (missing).')).toBe('En attente de la fin de 2 dépendances : « Créer les tâches approuvées » (bloquée), task-x (introuvable).');
  });
  it('translates a runtime title cut by a length limit, never a text of a person', () => {
    expect(fr('Objective satisfied: Approval of the plan and its tasks (for: Je voudrais compter une par')).toBe('Objectif atteint : Approbation du plan et de ses tâches (pour : Je voudrais compter une par');
    expect(fr('My own title (for: someone')).toBe('My own title (for: someone');
  });
  it('gives the kind of a task and the name of a document in words', () => {
    setLanguageForTests('fr');
    expect(taskKind('materialize')).toBe('Création des tâches');
    expect(taskKind('code-review')).toBe('Relecture du code');
    expect(taskKind('constructor')).toBe('constructor');
    const d = mapTaskDetail({ task: { id: 'task-a', title: 'x', status: 'COMPLETED' }, deliverables: [{ id: 'dlv-1', name: 'Decompose the objective into a task plan', version: 39, status: 'DRAFT' }] });
    expect(d.deliverables[0].name).toBe("Découper l'objectif en un plan de tâches");
  });
  it('translates the criterion the runtime wrote, long texts included, and keeps the others as written', () => {
    setLanguageForTests('fr');
    const d = mapTaskDetail({ task: { id: 'task-a', title: 'x', status: 'COMPLETED' }, acceptanceCriteriaStatus: [
      { index: 0, criterion: `Objective satisfied: Approval of the implementation plan (for: ${'long '.repeat(150)})`, status: 'MET' },
      { index: 1, criterion: 'The list shows five lines', status: 'PENDING' },
    ] });
    expect(d.acceptanceCriteriaStatus[0].criterion).toMatch(/^Objectif atteint : Approbation du plan d'implémentation \(pour : long /);
    expect(d.acceptanceCriteriaStatus[1].criterion).toBe('The list shows five lines');
  });
});
