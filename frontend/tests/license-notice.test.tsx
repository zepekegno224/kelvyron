// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// AGPL-3.0 section 13: the license notice (and the source link when the build has one) is shown to
// every user of the web UI, the sign-in page included, without a session.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { fakeHttp, jsonResponse, renderApp } from './helpers';
import { COMMUNITY, EDITION, LICENSE_ID, SOURCE_URL } from '../src/app/source';

const expired = () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token or a signed-in session is required.' } }, 401);
const AUTH = { storeIntegrity: { status: 'VALID' }, enrolled: true, methods: ['webauthn'] };

describe('license notice', () => {
  it('is visible on the sign-in page without a session', async () => {
    const { adapter } = fakeHttp({ '/session': expired, '/auth/status': AUTH, '/runtime/status': expired });
    renderApp(adapter, '/login', { root: true });
    expect(await screen.findByRole('button', { name: /Sign in with a passkey/ })).toBeInTheDocument();
    const notices = screen.getAllByTestId('license-notice');
    expect(notices.length).toBeGreaterThan(0);
    // This repository is the Community Edition (root package.json license).
    expect(LICENSE_ID).toBe('AGPL-3.0-or-later');
    expect(COMMUNITY).toBe(true);
    expect(EDITION).toBe('Community Edition');
    expect(notices[0]).toHaveTextContent('Community Edition');
    expect(notices[0]).toHaveTextContent('AGPL-3.0-or-later');
    const link = within(notices[0]).queryByRole('link', { name: 'Source code' });
    // The root package.json names the public repository: the link is there.
    expect(SOURCE_URL).toBe('https://github.com/zepekegno224/kelvyron');
    expect(link).toHaveAttribute('href', SOURCE_URL);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
