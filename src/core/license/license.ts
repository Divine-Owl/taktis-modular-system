import { sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalJson } from './canonical';
import { CORE_VERSION, LICENSE_PUBLIC_KEY } from './public-key';
import { satisfies } from './semver';

export interface LicenseClaims {
  licenseId: string;
  modules: string[];
  addons: string[];
  coreRange: string;
  issuedAt: string;
  expiresAt: string | null;
  installId?: string;
}

export interface SignedLicense {
  payload: string;
  signature: string;
}

export interface LicenseState {
  valid: boolean;
  readOnly: boolean;
  reason: 'ok' | 'missing' | 'malformed' | 'bad_signature' | 'expired' | 'core_incompatible' | 'install_mismatch';
  claims: LicenseClaims | null;
  source: string | null;
}

export function licensePayloadBase64(claims: LicenseClaims): string {
  return Buffer.from(canonicalJson(claims), 'utf8').toString('base64');
}

export function signLicense(claims: LicenseClaims, privateKeyPem: string): SignedLicense {
  const payload = licensePayloadBase64(claims);
  const signature = sign(null, Buffer.from(payload, 'base64'), privateKeyPem).toString('base64');
  return { payload, signature };
}

export function verifyLicense(
  signed: SignedLicense,
  options: { publicKey?: string; now?: Date; coreVersion?: string; installId?: string } = {},
): LicenseState {
  const publicKey = options.publicKey ?? LICENSE_PUBLIC_KEY;
  const now = options.now ?? new Date();
  const coreVersion = options.coreVersion ?? CORE_VERSION;

  let claims: LicenseClaims;
  try {
    const bytes = Buffer.from(signed.payload, 'base64');
    if (!verify(null, bytes, publicKey, Buffer.from(signed.signature, 'base64'))) {
      return { valid: false, readOnly: true, reason: 'bad_signature', claims: null, source: null };
    }
    claims = JSON.parse(bytes.toString('utf8')) as LicenseClaims;
  } catch {
    return { valid: false, readOnly: true, reason: 'malformed', claims: null, source: null };
  }

  if (claims.expiresAt !== null && new Date(claims.expiresAt).getTime() <= now.getTime()) {
    return { valid: false, readOnly: true, reason: 'expired', claims, source: null };
  }
  if (!satisfies(coreVersion, claims.coreRange)) {
    return { valid: false, readOnly: true, reason: 'core_incompatible', claims, source: null };
  }
  if (claims.installId !== undefined && options.installId !== undefined && claims.installId !== options.installId) {
    return { valid: false, readOnly: true, reason: 'install_mismatch', claims, source: null };
  }
  return { valid: true, readOnly: false, reason: 'ok', claims, source: null };
}

export function loadLicense(
  path = process.env.LICENSE_PATH ?? './license.json',
  options: { publicKey?: string; now?: Date; coreVersion?: string; installId?: string } = {},
): LicenseState {
  const absolute = resolve(path);
  if (!existsSync(absolute)) {
    return { valid: false, readOnly: true, reason: 'missing', claims: null, source: absolute };
  }
  try {
    const signed = JSON.parse(readFileSync(absolute, 'utf8')) as SignedLicense;
    const state = verifyLicense(signed, options);
    return { ...state, source: absolute };
  } catch {
    return { valid: false, readOnly: true, reason: 'malformed', claims: null, source: absolute };
  }
}

let cached: LicenseState | null = null;

export function currentLicense(installId?: string): LicenseState {
  if (!cached) cached = loadLicense(undefined, installId !== undefined ? { installId } : {});
  if (cached.valid && cached.claims?.installId !== undefined && installId !== undefined && cached.claims.installId !== installId) {
    return { ...cached, valid: false, readOnly: true, reason: 'install_mismatch' };
  }
  return cached;
}

export function setLicenseState(state: LicenseState | null): void {
  cached = state;
}

export function resetLicenseState(): void {
  cached = null;
}

export function moduleLicensed(moduleId: string): boolean {
  const state = currentLicense();
  return state.valid && (state.claims?.modules.includes(moduleId) ?? false);
}

export function hasAddon(addonId: string): boolean {
  const state = currentLicense();
  return state.valid && (state.claims?.addons.includes(addonId) ?? false);
}
