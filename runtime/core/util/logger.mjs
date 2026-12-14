// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Structured JSON-lines logger and telemetry sink. All payloads are redacted before writing.
import { appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ensureDir } from './fs.mjs';
import { redact } from '../../security/secret-redaction.mjs';
import { now } from './ids.mjs';
import { envValue } from './env.mjs';

export class Logger {
  constructor(file, { level = envValue(process.env, 'LOG_LEVEL') || 'info' } = {}) { this.file = file; this.level = level; }
  write(level, event, data = {}) {
    const order = { debug: 0, info: 1, warn: 2, error: 3 };
    if (order[level] < order[this.level]) return;
    if (!this.file) return;
    ensureDir(dirname(this.file));
    appendFileSync(this.file, `${JSON.stringify({ at: now(), level, event, ...redact(data) })}\n`);
  }
  debug(e, d) { this.write('debug', e, d); }
  info(e, d) { this.write('info', e, d); }
  warn(e, d) { this.write('warn', e, d); }
  error(e, d) { this.write('error', e, d); }
  metric(name, value, tags = {}) { this.write('info', 'metric', { name, value, tags }); }
}
