// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Structured error type shared by every module. Codes are stable and map to CLI exit codes.
export const EXIT_CODES = Object.freeze({
  OK: 0, ERROR: 1, USAGE: 2, VALIDATION: 3, UNAUTHORIZED: 4, NOT_FOUND: 5,
  CONFLICT: 6, PROVIDER: 7, LOCKED: 8, INTEGRITY: 9,
});

export class BootstrapError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'BootstrapError';
    this.code = code;
    this.details = details;
  }
  get exitCode() {
    return EXIT_CODES[this.code] ?? EXIT_CODES.ERROR;
  }
  toJSON() {
    return { error: this.code, message: this.message, details: this.details };
  }
}

export const fail = (code, message, details) => { throw new BootstrapError(code, message, details); };
