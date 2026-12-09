import { createHash, randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';

export const KEY_PREFIX = 'tk_';
export const RATE_LIMIT_PER_MINUTE = 60;
export const RATE_WINDOW_MS = 60_000;

export interface ApiKeyRow {
  id: string;
  key_hash: string;
  module_scope: string;
  label: string;
  last_used_at: string | null;
  created_at: string;
}

export interface IssuedApiKey {
  id: string;
  secret: string;
  moduleScope: string;
  label: string;
}

export type VerifyFailure = {
  ok: false;
  status: 401 | 403 | 429;
  code: 'unauthorized' | 'forbidden' | 'rate_limited';
  message: string;
};

export type VerifySuccess = { ok: true; keyId: string; moduleScope: string };

export function hashKey(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

const seen = new Map<string, number[]>();

/** Test hook: clear the in-process rate window. */
export function resetRateLimiter(): void {
  seen.clear();
}

/**
 * CR-18: one key per install is a policy, not a constraint. The secret is
 * returned once and only its SHA-256 is stored.
 */
export function issueApiKey(
  sqlite: Database.Database,
  input: { moduleScope: string; label: string; id: string },
  now = new Date(),
): IssuedApiKey {
  const secret = `${KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  sqlite
    .prepare('INSERT INTO core_api_keys (id, key_hash, module_scope, label, last_used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)')
    .run(input.id, hashKey(secret), input.moduleScope, input.label, now.toISOString());
  return { id: input.id, secret, moduleScope: input.moduleScope, label: input.label };
}

/**
 * Resolves the key, rejects a scope mismatch with 403, and enforces a per-key
 * sliding window. The database lookup is the only trusted identity.
 */
export function verifyApiKey(
  sqlite: Database.Database,
  secret: string,
  moduleId: string,
  now = new Date(),
): VerifySuccess | VerifyFailure {
  const row = sqlite.prepare('SELECT * FROM core_api_keys WHERE key_hash = ?').get(hashKey(secret)) as
    | ApiKeyRow
    | undefined;
  if (!row) return { ok: false, status: 401, code: 'unauthorized', message: 'invalid api key' };

  if (row.module_scope !== moduleId) {
    return { ok: false, status: 403, code: 'forbidden', message: `key is scoped to ${row.module_scope}` };
  }

  const windowStart = now.getTime() - RATE_WINDOW_MS;
  const hits = (seen.get(row.id) ?? []).filter((at) => at > windowStart);
  if (hits.length >= RATE_LIMIT_PER_MINUTE) {
    seen.set(row.id, hits);
    return { ok: false, status: 429, code: 'rate_limited', message: 'too many requests' };
  }
  hits.push(now.getTime());
  seen.set(row.id, hits);

  sqlite.prepare('UPDATE core_api_keys SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
  return { ok: true, keyId: row.id, moduleScope: row.module_scope };
}

export function requireIdempotency(headers: Headers): { ok: true; key: string } | { ok: false; status: 400 } {
  const key = headers.get('x-idempotency-key');
  return key && key.trim() !== '' ? { ok: true, key } : { ok: false, status: 400 };
}
