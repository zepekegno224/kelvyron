// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Browser side of the web sign-in and decision step-up (docs/security.md, "Web authentication and
// decisions"). No dependency: base64url, the canonical JSON the runtime uses (sorted keys), the
// SHA-256 digest of a decision binding through SubtleCrypto, and the conversion between the JSON
// options the runtime sends and navigator.credentials. Nothing here stores a secret: the private key
// never leaves the authenticator, and no credential material is kept by the page.
import type { BatchDecisionBinding, DecisionBinding, DeliverableApprovalBinding, TaskReviewBinding, ObjectiveBinding, ProviderConfigBinding, ProjectSettingsBinding } from '../../types/domain';

export function b64urlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new TypeError('not base64url');
  const pad = s.length % 4 === 2 ? '==' : s.length % 4 === 3 ? '=' : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Same serialization as runtime/core/util/ids.mjs canonical(): JSON with object keys sorted. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = (v as Record<string, unknown>)[k];
    return out;
  });
}

/** base64url(SHA-256(canonical(binding))): the WebAuthn challenge of a step-up (decision or provider change). */
export async function bindingDigest(binding: DecisionBinding | BatchDecisionBinding | ProviderConfigBinding | ProjectSettingsBinding | ObjectiveBinding | DeliverableApprovalBinding | TaskReviewBinding): Promise<string> {
  const data = new TextEncoder().encode(canonical(binding));
  return b64urlEncode(await crypto.subtle.digest('SHA-256', data));
}

/** Hex SHA-256 of a text (a provider key is represented by this digest in what the passkey signs). */
export async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const webauthnSupported = (): boolean =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function' && !!navigator.credentials?.get;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const descriptors = (v: unknown): PublicKeyCredentialDescriptor[] =>
  (Array.isArray(v) ? v : []).filter(isObj).filter((d) => typeof d.id === 'string').map((d) => ({ type: 'public-key' as const, id: b64urlDecode(d.id as string) }));

/** JSON creation options from POST /auth/enroll/options to what navigator.credentials.create takes. */
export function toCreationOptions(o: Json): PublicKeyCredentialCreationOptions {
  const rp = isObj(o.rp) ? o.rp : {}; const user = isObj(o.user) ? o.user : {};
  return {
    challenge: b64urlDecode(String(o.challenge)),
    rp: { id: String(rp.id), name: String(rp.name ?? 'KELVYRON') },
    user: { id: b64urlDecode(String(user.id)), name: String(user.name ?? 'kelvyron-owner'), displayName: String(user.displayName ?? 'KELVYRON owner') },
    pubKeyCredParams: (Array.isArray(o.pubKeyCredParams) ? o.pubKeyCredParams : []).filter(isObj).map((p) => ({ type: 'public-key' as const, alg: Number(p.alg) })),
    authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
    attestation: 'none',
    timeout: typeof o.timeout === 'number' ? o.timeout : 120_000,
    excludeCredentials: descriptors(o.excludeCredentials),
  };
}

/** JSON request options (login or decision) to what navigator.credentials.get takes. */
export function toRequestOptions(o: Json): PublicKeyCredentialRequestOptions {
  return {
    challenge: b64urlDecode(String(o.challenge)),
    rpId: String(o.rpId),
    allowCredentials: descriptors(o.allowCredentials),
    userVerification: 'required',
    timeout: typeof o.timeout === 'number' ? o.timeout : 120_000,
  };
}

/** A created or asserted credential as the JSON the runtime verifies (all binary fields base64url). */
export function credentialToJson(c: PublicKeyCredential): Json {
  const r = c.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  const response: Json = { clientDataJSON: b64urlEncode(r.clientDataJSON) };
  if ('attestationObject' in r && r.attestationObject) response.attestationObject = b64urlEncode(r.attestationObject);
  if ('authenticatorData' in r && r.authenticatorData) {
    response.authenticatorData = b64urlEncode(r.authenticatorData);
    response.signature = b64urlEncode(r.signature);
  }
  return { id: c.id, rawId: b64urlEncode(c.rawId), type: c.type, response };
}

/** The authenticator boundary; tests inject a fake. */
export interface PasskeyClient {
  create(options: Json): Promise<Json>;
  get(options: Json): Promise<Json>;
}

function notAllowed(e: unknown): Error {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError') return new Error('The passkey prompt was cancelled or timed out. Nothing was sent.');
  if (name === 'InvalidStateError') return new Error('This passkey is already enrolled.');
  if (name === 'SecurityError') return new Error('The browser refused the passkey for this address. Open the web UI at http://localhost (not 127.0.0.1).');
  return new Error('The passkey operation failed in the browser. Nothing was sent.');
}

export const browserPasskeys: PasskeyClient = {
  async create(options) {
    if (!webauthnSupported()) throw new Error('This browser does not support passkeys (WebAuthn).');
    try {
      const c = await navigator.credentials.create({ publicKey: toCreationOptions(options) });
      if (!c) throw new Error('no credential');
      return credentialToJson(c as PublicKeyCredential);
    } catch (e) { throw notAllowed(e); }
  },
  async get(options) {
    if (!webauthnSupported()) throw new Error('This browser does not support passkeys (WebAuthn).');
    try {
      const c = await navigator.credentials.get({ publicKey: toRequestOptions(options) });
      if (!c) throw new Error('no credential');
      return credentialToJson(c as PublicKeyCredential);
    } catch (e) { throw notAllowed(e); }
  },
};
