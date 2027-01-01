// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { tr } from '../i18n';

/**
 * Why an action is off while the first answers of the runtime are on their way, or null once they
 * came. Without this a page that was still loading said the runtime was unavailable (seen live).
 */
export function stillChecking(...answers: readonly { status: string }[]): string | null {
  return answers.some((a) => a.status === 'loading') ? tr('Checking what you can do here...') : null;
}
