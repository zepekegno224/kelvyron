// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// The errors the interface writes itself are shown in its language: every message thrown in
// services/ has a French text (read from the sources, so a new one without French fails here), the
// titles too, and a page that cannot load shows no English sentence in French.
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FR, setLanguageForTests } from '../src/i18n';
import { errorText } from '../src/i18n/errors';
import { ErrorState } from '../src/components/shared/states';
import { GapNotice } from '../src/components/control/ui';
import { ApiAuthError, ApiResponseError, ApiUnavailableError, BackendGapError, OperationUnavailableError, describeError, errorLine } from '../src/services/api/errors';
import { HttpRuntimeAdapter } from '../src/services/api/http-adapter';

const SOURCES = import.meta.glob<string>('../src/services/**/*.ts', { query: '?raw', import: 'default', eager: true });
// Never shown: caught where it is thrown, and a mistake in the build settings.
const INTERNAL = [/^no credential$/, /^VITE_KELVYRON_API_BASE /];

function thrown(): { messages: string[]; features: string[]; refusals: string[] } {
  const messages: string[] = []; const features: string[] = []; const refusals: string[] = [];
  for (const code of Object.values(SOURCES)) {
    for (const m of code.matchAll(/new (?:\w*Error)\(\s*(?:'((?:\\.|[^'\\\n])*)'|`((?:\$\{(?:[^{}])*\}|[^`$])*)`)/g)) {
      messages.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2].replace(/\$\{[^{}]*\}/g, (x) => (/status/.test(x) ? '500' : /what/.test(x) ? 'sign in' : /feature/.test(x) ? 'Usage' : '/tasks')));
    }
    for (const m of code.matchAll(/\['([^'\n]+)', 'GET \//g)) features.push(m[1]);
    for (const m of code.matchAll(/this\.refuse\('([^'\n]+)'\)/g)) refusals.push(m[1]);
  }
  return { messages: [...new Set(messages)].filter((t) => !INTERNAL.some((re) => re.test(t))), features: [...new Set(features)], refusals: [...new Set(refusals)] };
}

const fails = (status: number, body: unknown) => new HttpRuntimeAdapter({
  baseUrl: '/api/v1', fetchImpl: (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch,
});

describe('error texts', () => {
  afterEach(() => setLanguageForTests('en'));

  it('every message, view name and refusal written in services/ has its French', () => {
    const { messages, features, refusals } = thrown();
    expect(messages.length, 'the sources were read').toBeGreaterThan(80);
    expect(features.length).toBeGreaterThan(8);
    expect(refusals.length).toBeGreaterThan(15);
    expect(messages.every((t) => errorText(t) === t), 'English stays as written').toBe(true);
    setLanguageForTests('fr');
    expect(messages.filter((t) => errorText(t) === t)).toEqual([]);
    expect([...features, ...refusals].filter((t) => !Object.hasOwn(FR, t))).toEqual([]);
  });

  it('the title and the message follow the language chosen after the error happened', async () => {
    const error = await fails(404, { error: { code: 'NOT_FOUND', message: 'Unknown task.' } }).getMission('msn-1').catch((e: unknown) => e);
    expect(errorLine(error)).toBe('Runtime returned an error: The runtime has no such record.');
    setLanguageForTests('fr');
    expect(errorLine(error)).toBe('KELVYRON a signalé une erreur : KELVYRON ne trouve pas cet élément.');
  });

  it('each kind of error has a French title; a text of the browser stays as written', () => {
    setLanguageForTests('fr');
    const title = (e: unknown) => describeError(e).title;
    expect(title(new ApiUnavailableError('x'))).toBe('KELVYRON est indisponible');
    expect(title(new ApiAuthError('x', 401))).toBe('Session expirée ou absente');
    expect(title(new ApiAuthError('x', 403))).toBe('Accès refusé');
    expect(title(new ApiResponseError('x'))).toBe('KELVYRON a signalé une erreur');
    expect(title(new OperationUnavailableError('x'))).toBe('Non disponible');
    expect(describeError(new Error('Out of memory'))).toEqual({ kind: 'unknown', title: 'Erreur inattendue', message: 'Out of memory' });
    expect(describeError('Invalid task id.').message).toBe('Identifiant de tâche invalide.');
  });

  it('a page that cannot load, and a view an older runtime does not serve, are in French', async () => {
    setLanguageForTests('fr');
    const error = await fails(500, {}).getRuntimeStatus().catch((e: unknown) => e);
    const { unmount } = render(<ErrorState error={error} onRetry={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('KELVYRON a signalé une erreurKELVYRON a répondu par une erreur (HTTP 500).');
    unmount();
    render(<GapNotice error={new BackendGapError('Mission logs', 'GET /missions/{id}/log')} />);
    expect(screen.getByRole('note')).toHaveTextContent('Journaux de la mission');
    expect(screen.getByRole('note')).not.toHaveTextContent('Mission logs');
  });

  it('a write that gets no answer does not claim that nothing changed', async () => {
    let n = 0;
    const adapter = new HttpRuntimeAdapter({ baseUrl: '/api/v1', fetchImpl: (async () => {
      if (n++ === 0) return new Response(JSON.stringify({ authenticated: true, csrfToken: 'c'.repeat(43) }), { status: 200, headers: { 'content-type': 'application/json' } });
      throw new TypeError('network');
    }) as typeof fetch });
    const error = await adapter.checkProviders().catch((e: unknown) => e) as Error;
    expect(error).toBeInstanceOf(ApiUnavailableError);
    expect(error.message).not.toMatch(/nothing was changed/i);
  });
});
