import { createHash, randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../db/tx';
import type { Role } from './permissions';

export const SESSION_COOKIE = 'taktis_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 12;

export interface SessionUser {
  id: string;
  businessId: string;
  email: string;
  name: string;
  role: Role;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function issueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function createSession(
  sqlite: Database.Database,
  userId: string,
  meta: { userAgent?: string; ip?: string } = {},
  now = new Date(),
): string {
  const token = issueToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare('INSERT INTO core_sessions (id_hash, user_id, expires_at, user_agent, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hashToken(token), userId, expiresAt, meta.userAgent ?? null, meta.ip ?? null, now.toISOString());
  });
  return token;
}

export function findSession(sqlite: Database.Database, token: string, now = new Date()): SessionUser | null {
  const row = sqlite
    .prepare(
      `SELECT u.id, u.business_id, u.email, u.name, u.role, s.expires_at
       FROM core_sessions s JOIN core_users u ON u.id = s.user_id
       WHERE s.id_hash = ? AND u.active = 1`,
    )
    .get(hashToken(token)) as
    | { id: string; business_id: string; email: string; name: string; role: Role; expires_at: string }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    deleteSession(sqlite, token);
    return null;
  }
  return { id: row.id, businessId: row.business_id, email: row.email, name: row.name, role: row.role };
}

export function deleteSession(sqlite: Database.Database, token: string): void {
  sqlite.prepare('DELETE FROM core_sessions WHERE id_hash = ?').run(hashToken(token));
}

export function deleteExpiredSessions(sqlite: Database.Database, now = new Date()): number {
  const result = sqlite.prepare('DELETE FROM core_sessions WHERE expires_at <= ?').run(now.toISOString());
  return result.changes;
}
