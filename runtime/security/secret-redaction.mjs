// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Secret detection and redaction. Applied to audit records, reports, provider prompts and CLI output.
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, 'PRIVATE_KEY'],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, 'ANTHROPIC_KEY'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, 'OPENAI_KEY'],
  [/\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g, 'STRIPE_KEY'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, 'GOOGLE_KEY'],
  [/\bxai-[A-Za-z0-9_-]{20,}/g, 'XAI_KEY'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, 'GITHUB_TOKEN'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'GITHUB_TOKEN'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AWS_ACCESS_KEY'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, 'SLACK_TOKEN'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, 'JWT'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, 'BEARER', 1],
  [/((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\s*[:=]\s*["']?)[^\s"',;]{4,}/gi, 'CREDENTIAL', 1],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/]+:)[^@\s]+(@)/gi, 'URL_PASSWORD', 2],
];

const SENSITIVE_KEY = /(pass(word)?|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|credential|authorization|cookie|session[_-]?id|access[_-]?key)/i;

export const isSensitiveKey = (key) => SENSITIVE_KEY.test(String(key));
// Token COUNTS (usage: inputTokens, cache_read_input_tokens, maxTokens...) are not credentials: a
// numeric value under one of these exact names is kept. Any other "token" key stays redacted.
const TOKEN_COUNT_KEY = /^(input|output|cache[_-]?(read|write|creation)([_-]?input)?|cached[_-]?input|total|max|prompt|completion|reasoning)[_-]?tokens$/i;
const isTokenCount = (key, v) => typeof v === 'number' && TOKEN_COUNT_KEY.test(String(key));

// Values of secret-named environment variables are redacted verbatim wherever they appear.
const SECRET_ENV_NAME = /(pass(word)?|passwd|secret|token|api[_-]?key|apikey|private[_-]?key|credential|access[_-]?key)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function envSecrets(env = process.env) {
  return Object.entries(env)
    .filter(([k, v]) => SECRET_ENV_NAME.test(k) && typeof v === 'string' && v.length >= 8 && !UUID.test(v) && !/^(true|false|\d+)$/i.test(v))
    .map(([, v]) => v);
}

export function redactString(text, { env = process.env } = {}) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const secret of envSecrets(env)) out = out.split(secret).join('[REDACTED:ENV]');
  for (const [re, label, keep] of PATTERNS) {
    out = out.replace(re, (...m) => {
      if (keep === 1) return `${m[1]}[REDACTED:${label}]`;
      if (keep === 2) return `${m[1]}[REDACTED:${label}]${m[2]}`;
      return `[REDACTED:${label}]`;
    });
  }
  return out;
}

export function redact(value, opts = {}, depth = 0) {
  if (depth > 20) return '[REDACTED:DEPTH]';
  if (typeof value === 'string') return redactString(value, opts);
  if (Array.isArray(value)) return value.map((v) => redact(v, opts, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSensitiveKey(k) && !isTokenCount(k, v) && v != null && typeof v !== 'object' && typeof v !== 'boolean' ? '[REDACTED:FIELD]' : redact(v, opts, depth + 1);
    }
    return out;
  }
  return value;
}

export function containsSecret(text, opts) {
  return typeof text === 'string' && redactString(text, opts) !== text;
}

// Files that must never be read into AI context or reports.
const SECRET_FILES = [/(^|\/)\.env(\..*)?$/, /\.pem$/, /\.key$/, /(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/, /\.p12$/, /\.pfx$/, /(^|\/)credentials(\.json)?$/, /(^|\/)\.npmrc$/, /(^|\/)\.netrc$/, /secrets?\.(json|ya?ml|toml)$/];
export const isSecretFile = (path) => SECRET_FILES.some((re) => re.test(path)) && !/\.(example|sample|template|dist)$/.test(path);
