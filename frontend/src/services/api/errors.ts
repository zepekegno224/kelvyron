// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { TaskStartability } from '../../types/domain';
import { tr } from '../../i18n';
import { errorText } from '../../i18n/errors';

/** No server answered, or the endpoint does not exist yet. Never treated as success. */
export class ApiUnavailableError extends Error {
  readonly kind = 'unavailable' as const;
  constructor(message: string, readonly endpoint?: string) {
    super(message);
    this.name = 'ApiUnavailableError';
  }
}

/**
 * The current runtime API has no endpoint for this read model yet. Thrown by the HTTP adapter
 * without sending any request; `proposed` names the endpoint the backend would need to add.
 * Extends ApiUnavailableError so generic error handling keeps treating it as "no data".
 */
export class BackendGapError extends ApiUnavailableError {
  readonly gap = true as const;
  constructor(readonly feature: string, readonly proposed: string) {
    super(`${feature} is not available from this runtime yet. The backend needs ${proposed}.`, proposed);
    this.name = 'BackendGapError';
  }
}

export const isBackendGap = (e: unknown): e is BackendGapError => e instanceof BackendGapError;

/** The session is missing, expired or lacks permission. */
export class ApiAuthError extends Error {
  readonly kind = 'auth' as const;
  /** `code`: the runtime error code of a write request (SESSION_REQUIRED, CSRF_REFUSED, STEP_UP_REFUSED...). */
  constructor(message: string, readonly status: 401 | 403, readonly code?: string) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

/** The server answered with an error or an invalid payload. */
export class ApiResponseError extends Error {
  readonly kind = 'response' as const;
  /** `startability`: why a task cannot start (POST /tasks/{id}/run answered 409 NOT_STARTABLE). */
  constructor(message: string, readonly status?: number, readonly code?: string, readonly startability: TaskStartability | null = null) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

/** The operation is deliberately not available in this mode (demo, or missing backend contract). */
export class OperationUnavailableError extends Error {
  readonly kind = 'operation-unavailable' as const;
  constructor(message: string) {
    super(message);
    this.name = 'OperationUnavailableError';
  }
}

export type KnownApiError = ApiUnavailableError | ApiAuthError | ApiResponseError | OperationUnavailableError;

/** What to show of an error, in the interface language (src/i18n/errors.ts). */
export function describeError(error: unknown): { title: string; message: string; kind: KnownApiError['kind'] | 'unknown' } {
  const message = errorText(error instanceof Error ? error.message : String(error));
  if (error instanceof ApiUnavailableError) return { kind: error.kind, title: tr('Runtime API unavailable'), message };
  if (error instanceof ApiAuthError) return { kind: error.kind, title: error.status === 401 ? tr('Session expired or missing') : tr('Permission denied'), message };
  if (error instanceof ApiResponseError) return { kind: error.kind, title: tr('Runtime returned an error'), message };
  if (error instanceof OperationUnavailableError) return { kind: error.kind, title: tr('Not available'), message };
  return { kind: 'unknown', title: tr('Unexpected error'), message };
}

/** The same on one line: "title: message". */
export function errorLine(error: unknown): string {
  const { title, message } = describeError(error);
  return tr('{title}: {message}', { title, message });
}
