import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../db/tx';
import { hashPassword, verifyPassword } from './password';
import type { Role } from './permissions';
import { createSession } from './sessions';

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export interface AuthenticatedUser {
  id: string;
  businessId: string;
  email: string;
  name: string;
  role: Role;
}

export type LoginResult =
  | { ok: true; token: string; user: AuthenticatedUser }
  | { ok: false; reason: 'invalid' | 'locked' | 'inactive'; lockedUntil?: string };

interface UserRow {
  id: string;
  business_id: string;
  email: string;
  name: string;
  role: Role;
  active: number;
  password_hash: string;
  failed_attempts: number;
  locked_until: string | null;
}

export function login(
  sqlite: Database.Database,
  email: string,
  password: string,
  meta: { userAgent?: string; ip?: string } = {},
  now = new Date(),
): LoginResult {
  const normalized = email.normalize('NFKC').trim().toLowerCase();
  const user = sqlite.prepare('SELECT * FROM core_users WHERE email = ?').get(normalized) as UserRow | undefined;

  const sessionMeta = meta;

  if (!user) {
    verifyPassword(password, hashPassword('decoy'));
    return { ok: false, reason: 'invalid' };
  }
  if (user.active !== 1) return { ok: false, reason: 'inactive' };

  if (user.locked_until && new Date(user.locked_until).getTime() > now.getTime()) {
    return { ok: false, reason: 'locked', lockedUntil: user.locked_until };
  }

  if (!verifyPassword(password, user.password_hash)) {
    const failures = user.failed_attempts + 1;
    const lockedUntil =
      failures >= MAX_FAILED_ATTEMPTS ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000).toISOString() : null;
    withTx(sqlite, (tx) => {
      tx.sqlite
        .prepare('UPDATE core_users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?')
        .run(failures, lockedUntil, now.toISOString(), user.id);
    });
    if (lockedUntil) return { ok: false, reason: 'locked', lockedUntil };
    return { ok: false, reason: 'invalid' };
  }

  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare('UPDATE core_users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(now.toISOString(), user.id);
  });

  const token = createSession(sqlite, user.id, sessionMeta, now);
  return {
    ok: true,
    token,
    user: {
      id: user.id,
      businessId: user.business_id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
  };
}

export function createUser(
  sqlite: Database.Database,
  input: { businessId: string; email: string; name: string; password: string; role: Role },
  now = new Date(),
): string {
  const id = randomUUID();
  const ts = now.toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        'INSERT INTO core_users (id, business_id, email, password_hash, name, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
      )
      .run(id, input.businessId, input.email.normalize('NFKC').trim().toLowerCase(), hashPassword(input.password), input.name, input.role, ts, ts);
  });
  return id;
}
