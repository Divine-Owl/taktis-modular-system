import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import type Database from 'better-sqlite3';

const PREFIX = 'v1';

const keyCache = new Map<string, Buffer>();

function key(): Buffer {
  const secret = process.env.SESSION_SECRET ?? '';
  if (process.env.NODE_ENV === 'production' && (secret.length < 32 || secret === 'change-this-to-a-secure-random-secret')) {
    throw new Error('SESSION_SECRET must be a random string of at least 32 characters in production');
  }
  const effective = secret || 'dev-session-secret';
  const cached = keyCache.get(effective);
  if (cached) return cached;
  const derived = scryptSync(effective, 'taktis-credentials', 32);
  keyCache.set(effective, derived);
  return derived;
}

export function encryptJson(value: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${Buffer.concat([iv, tag, ciphertext]).toString('base64')}`;
}

export function decryptJson(payload: string): Record<string, string> {
  const [prefix, body] = payload.split(':');
  if (prefix !== PREFIX || !body) throw new Error('unknown credential format');
  const raw = Buffer.from(body, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plain) as Record<string, string>;
}

export function maskValue(value: string): string {
  if (value.length <= 4) return '****';
  return `****${value.slice(-4)}`;
}

export function maskCredentials(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([name, secret]) => [name, maskValue(secret)]));
}

export interface IntegrationRow {
  id: string;
  provider: string;
  credentials: string | null;
  pending_credentials: string | null;
  status: 'unconfigured' | 'ok' | 'degraded' | 'disabled';
  last_check_at: string | null;
  updated_at: string;
}

export function getIntegration(sqlite: Database.Database, provider: string): IntegrationRow | null {
  return (sqlite.prepare('SELECT * FROM core_integrations WHERE provider = ?').get(provider) as IntegrationRow | undefined) ?? null;
}

export function getCredentials(sqlite: Database.Database, provider: string): Record<string, string> | null {
  const row = getIntegration(sqlite, provider);
  if (!row?.credentials) return null;
  return decryptJson(row.credentials);
}

export function getMaskedCredentials(sqlite: Database.Database, provider: string): Record<string, string> | null {
  const value = getCredentials(sqlite, provider);
  return value === null ? null : maskCredentials(value);
}

export function saveCredentials(sqlite: Database.Database, provider: string, value: Record<string, string>, now = new Date()): void {
  const encrypted = encryptJson(value);
  sqlite
    .prepare(
      `INSERT INTO core_integrations (id, provider, credentials, pending_credentials, status, last_check_at, updated_at)
       VALUES (?, ?, ?, NULL, 'ok', ?, ?)
       ON CONFLICT(provider) DO UPDATE SET credentials = excluded.credentials, pending_credentials = NULL, status = 'ok', last_check_at = excluded.last_check_at, updated_at = excluded.updated_at`,
    )
    .run(`${provider}-integration`, provider, encrypted, now.toISOString(), now.toISOString());
}

export interface RotateResult {
  rotated: boolean;
  reason?: string;
}

/**
 * Writes the candidate into pending_credentials, runs the test, and only then
 * promotes it. A failed test leaves the active credential untouched.
 */
export function rotateCredentials(
  sqlite: Database.Database,
  provider: string,
  next: Record<string, string>,
  test: (candidate: Record<string, string>) => boolean | Promise<boolean>,
  now = new Date(),
): Promise<RotateResult> {
  const pending = encryptJson(next);
  sqlite
    .prepare(
      `INSERT INTO core_integrations (id, provider, credentials, pending_credentials, status, last_check_at, updated_at)
       VALUES (?, ?, NULL, ?, 'degraded', NULL, ?)
       ON CONFLICT(provider) DO UPDATE SET pending_credentials = excluded.pending_credentials, updated_at = excluded.updated_at`,
    )
    .run(`${provider}-integration`, provider, pending, now.toISOString());

  return Promise.resolve(test(next)).then((passed) => {
    if (!passed) {
      sqlite
        .prepare('UPDATE core_integrations SET pending_credentials = NULL, status = ?, updated_at = ? WHERE provider = ?')
        .run(getIntegration(sqlite, provider)?.credentials ? 'ok' : 'unconfigured', now.toISOString(), provider);
      return { rotated: false, reason: 'test failed' };
    }
    sqlite
      .prepare(
        'UPDATE core_integrations SET credentials = ?, pending_credentials = NULL, status = ?, last_check_at = ?, updated_at = ? WHERE provider = ?',
      )
      .run(pending, 'ok', now.toISOString(), now.toISOString(), provider);
    return { rotated: true };
  });
}
