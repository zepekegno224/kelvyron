// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Texts written by the runtime, shown in French when the interface is in French (src/i18n/runtime.ts).
// The fixed texts are read from the runtime sources themselves, so a new built-in workflow step, risk
// class or security check without its French fails here.
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '../src/i18n';
import { runtimeText } from '../src/i18n/runtime';
import { EVENT_FR, RUNTIME_FR } from '../src/i18n/runtime-fr';
import { mapActivity, mapPolicies, mapTask, mapWorkItem } from '../src/services/api/mappers';
import serverSource from '../../runtime/api/server.mjs?raw';

const definitions = import.meta.glob('../../runtime/core/workflow-engine/definitions/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const SHOWN = ['name', 'title', 'description', 'acceptanceCriteria', 'completionCriteria', 'outputs', 'inputs', 'expectedOutputs', 'objective', 'deliverable'];

function definitionTexts(): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, key: string) => {
    if (typeof v === 'string') { if (SHOWN.includes(key)) out.add(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  for (const d of Object.values(definitions)) walk(d, '');
  return [...out];
}

afterEach(() => setLanguageForTests('en'));

describe('runtime texts in French', () => {
  it('every text of the built-in workflows has its French', () => {
    const texts = definitionTexts();
    expect(texts.length).toBeGreaterThan(50);
    expect(texts.filter((t) => !Object.hasOwn(RUNTIME_FR, t))).toEqual([]);
  });

  it('every risk class and security check name of the API has its French', () => {
    const classBlock = /const CLASS_TEXT = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(serverSource)?.[1] ?? '';
    const classTexts = [...classBlock.matchAll(/^\s*[A-Z_]+: '((?:[^'\\]|\\.)*)',?$/gm)].map((m) => m[1].replace(/\\'/g, "'"));
    expect(classTexts).toHaveLength(5);
    const names = [...serverSource.matchAll(/add\('[a-z-]+', '([^']+)'/g), ...serverSource.matchAll(/\['[a-z-]+', '([A-Z][^']+)', '[a-z]+'\]/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(8);
    expect([...classTexts, ...names].filter((t) => !Object.hasOwn(RUNTIME_FR, t))).toEqual([]);
  });

  it('no French text has an em dash', () => {
    const dash = '—';
    expect([...Object.values(RUNTIME_FR), ...Object.values(EVENT_FR)].filter((v) => v.includes(dash))).toEqual([]);
  });

  it('in English every text is shown as written', () => {
    expect(runtimeText('Human approval of the plan')).toBe('Human approval of the plan');
  });

  it('known sentence shapes are translated, with their runtime parts; anything else is kept as written', () => {
    setLanguageForTests('fr');
    expect(runtimeText('Implement the approved plan (for: ship the export)')).toBe('Implémenter le plan approuvé (pour : ship the export)');
    expect(runtimeText('Implement the change (rework 2)')).toBe('Implémenter la modification (reprise 2)');
    expect(runtimeText('task-sd-verify: dependencies')).toBe('task-sd-verify : dépendances');
    expect(runtimeText('awaiting approval apr-3a1f90 (git.merge.worktree on edge-infra/main)')).toBe("en attente de l'approbation apr-3a1f90 (git.merge.worktree sur edge-infra/main)");
    expect(runtimeText('Failed: provider timed out. Not retried automatically: its run is not on autopilot.')).toBe("Échec : provider timed out. Pas de relance automatique : son exécution n'est pas en pilote automatique.");
    expect(runtimeText('Autopilot paused: No progress after 3 attempts in a row (task-a). Look at the blocked or failed task, fix the cause, then turn the autopilot on again.'))
      .toBe("Pilote automatique en pause : Aucun progrès après 3 tentatives d'affilée (task-a). Regardez la tâche bloquée ou en échec, corrigez la cause, puis réactivez le pilote automatique.");
    expect(runtimeText('workflow.started by cli (runId=run-1)')).toBe('Workflow démarré par cli (runId=run-1)');
    expect(runtimeText('custom.event by alice')).toBe('custom.event par alice');
    // A title written by a person or a model is not a runtime text.
    expect(runtimeText('Modéliser la taille du marché')).toBe('Modéliser la taille du marché');
    expect(runtimeText('Write the launch plan')).toBe('Write the launch plan');
  });

  it('the API answers are read in the interface language', () => {
    setLanguageForTests('fr');
    const task = mapTask({ id: 'task-a', title: 'Human approval of the plan', objective: 'Clarify objective, scope and constraints (for: open a gym)', status: 'BLOCKED', acceptanceCriteria: ['Scope, constraints and open questions listed'], blockedReason: 'dependencies' });
    // The former name of a step: the agents may have decided it, so it no longer says who decides.
    expect(task.title).toBe('Approbation du plan');
    expect(runtimeText('Human acceptance of the delivered work')).toBe('Acceptation du travail livré');
    expect(runtimeText('Acceptance of the delivered work')).toBe('Acceptation du travail livré');
    expect(runtimeText('Agent runs covered by the autonomy mandate apr-1: 2 tasks may run in the sandbox without asking, as long as it is valid.'))
      .toBe('Exécutions d\'agents couvertes par le mandat d\'autonomie apr-1 : 2 tâches peuvent s\'exécuter dans la sandbox sans demander, tant qu\'il est valable.');
    expect(task.objective).toBe("Clarifier l'objectif, le périmètre et les contraintes (pour : open a gym)");
    expect(task.acceptanceCriteria).toEqual(['Périmètre, contraintes et questions ouvertes listés']);
    // Parsed by the interface (taskGraph), so kept as written and translated where it is shown.
    expect(task.blockedReason).toBe('dependencies');
    const work = mapWorkItem({ kind: 'review', taskId: 'task-a', reason: 'Waiting for a human review of its result.' });
    expect(work?.reason).toBe('En attente de la revue de son résultat par une personne.');
    expect(mapActivity({ id: 'e1', type: 'task.created', message: 'task.created by orchestrator (taskId=task-a)', at: '2026-01-01T00:00:00Z' }).message).toBe('Tâche créée par orchestrator (taskId=task-a)');
    const p = mapPolicies({ classes: [{ class: 'READ_ONLY', description: 'Reads only. Runs without approval.', operations: 1 }], operations: [] });
    expect(p.classes[0].description).toBe("Lecture seule. S'exécute sans approbation.");
  });

  it('the isolation self-test texts of the security report are translated', () => {
    setLanguageForTests('fr');
    expect(runtimeText('Last self-test 2026-12-01T10:00:00.000Z (PASS) is out of date: it is older than 7 days. Run "kelvyron doctor" again.'))
      .toBe('Le dernier autotest (2026-12-01T10:00:00.000Z, PASS) est périmé : il date de plus de 7 jours. Relancez "kelvyron doctor".');
    expect(runtimeText('The recorded self-test cannot be trusted: the record does not verify: it was modified, or written without the KELVYRON signing key. Run "kelvyron doctor" again.'))
      .toBe("L'autotest enregistré n'est pas fiable : l'enregistrement ne se vérifie pas : il a été modifié, ou écrit sans la clé de signature de KELVYRON. Relancez \"kelvyron doctor\".");
    expect(runtimeText('1 probe(s) denied inside the sandbox (forbiddenEnv)')).toBe('1 sonde(s) refusée(s) dans la sandbox (forbiddenEnv)');
  });
});
