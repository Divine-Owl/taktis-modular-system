import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type Database from 'better-sqlite3';
import { createUser, login, MAX_FAILED_ATTEMPTS } from '@/core/auth/login';
import { can, requirePermission } from '@/core/auth/permissions';
import { createSession, findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { runMigrations } from '@/core/db/migrate';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { tempDir } from '../helpers/db';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { POST as logoutRoute } from '@/app/api/auth/logout/route';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');

interface Fixture {
  sqlite: Database.Database;
  file: string;
  ownerId: string;
  staffId: string;
  cleanup(): void;
}

function fixture(): Fixture {
  const dir = tempDir('taktis-auth-');
  const file = join(dir, 'auth.db');
  const { openDatabase } = require('@/core/db/client') as typeof import('@/core/db/client');
  const sqlite = openDatabase(file);
  runMigrations(sqlite, { roots: [{ module: 'core', dir: CORE_DIR }], addons: [] });
  const ts = '2026-12-10T00:00:00.000Z';
  sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('business', 'Toko Uji', ts, ts);
  const ownerId = createUser(sqlite, {
    businessId: 'business',
    email: 'owner@example.com',
    name: 'Owner',
    password: 'rahasia-owner',
    role: 'owner',
  });
  const staffId = createUser(sqlite, {
    businessId: 'business',
    email: 'staff@example.com',
    name: 'Staff',
    password: 'rahasia-staff',
    role: 'staff',
  });
  const previousEnv = process.env.DATABASE_URL;
  process.env.DATABASE_URL = file;
  setDatabase(sqlite, file);
  return {
    sqlite,
    file,
    ownerId,
    staffId,
    cleanup() {
      resetDatabase();
      sqlite.close();
      if (previousEnv === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousEnv;
    },
  };
}

test('a correct password creates a session', () => {
  const f = fixture();
  try {
    const result = login(f.sqlite, 'owner@example.com', 'rahasia-owner');
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.user.role, 'owner');
    const session = findSession(f.sqlite, result.token);
    assert.equal(session?.id, f.ownerId);
  } finally {
    f.cleanup();
  }
});

test('the session token is never stored in plaintext', () => {
  const f = fixture();
  try {
    const result = login(f.sqlite, 'owner@example.com', 'rahasia-owner');
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const plain = f.sqlite.prepare('SELECT COUNT(*) AS n FROM core_sessions WHERE id_hash = ?').get(result.token) as { n: number };
    assert.equal(plain.n, 0);
    const hashed = f.sqlite.prepare('SELECT COUNT(*) AS n FROM core_sessions').get() as { n: number };
    assert.equal(hashed.n, 1);
  } finally {
    f.cleanup();
  }
});

test('five failures lock the account and an expired lock releases it', () => {
  const f = fixture();
  try {
    for (let attempt = 1; attempt <= MAX_FAILED_ATTEMPTS; attempt += 1) {
      const result = login(f.sqlite, 'owner@example.com', 'wrong-password');
      assert.equal(result.ok, false);
    }
    const locked = login(f.sqlite, 'owner@example.com', 'rahasia-owner');
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.reason, 'locked');

    f.sqlite
      .prepare('UPDATE core_users SET locked_until = ? WHERE email = ?')
      .run('2020-01-01T00:00:00.000Z', 'owner@example.com');
    const after = login(f.sqlite, 'owner@example.com', 'rahasia-owner');
    assert.equal(after.ok, true);
  } finally {
    f.cleanup();
  }
});

test('an expired session is rejected and removed', () => {
  const f = fixture();
  try {
    const token = createSession(f.sqlite, f.ownerId, {}, new Date('2026-01-01T00:00:00.000Z'));
    const found = findSession(f.sqlite, token, new Date('2026-12-10T00:00:00.000Z'));
    assert.equal(found, null);
    const rows = f.sqlite.prepare('SELECT COUNT(*) AS n FROM core_sessions').get() as { n: number };
    assert.equal(rows.n, 0);
  } finally {
    f.cleanup();
  }
});

test('the login route sets an httpOnly session cookie', async () => {
  const f = fixture();
  try {
    const response = await loginRoute(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', password: 'rahasia-owner' }),
      }),
    );
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie') ?? '';
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=`));
  } finally {
    f.cleanup();
  }
});

test('a bad password returns 401 without a cookie', async () => {
  const f = fixture();
  try {
    const response = await loginRoute(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.com', password: 'nope' }),
      }),
    );
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
  } finally {
    f.cleanup();
  }
});

test('logout invalidates the session server-side', async () => {
  const f = fixture();
  try {
    const result = login(f.sqlite, 'owner@example.com', 'rahasia-owner');
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const response = await logoutRoute(
      new Request('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: { cookie: `${SESSION_COOKIE}=${result.token}` },
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(findSession(f.sqlite, result.token), null);
  } finally {
    f.cleanup();
  }
});

test('staff is denied an owner-only permission', () => {
  assert.equal(can('staff', 'users.manage'), false);
  const guard = requirePermission('staff', 'users.manage');
  assert.equal(guard.ok, false);
  if (!guard.ok) assert.equal(guard.status, 403);
  assert.equal(can('owner', 'users.manage'), true);
  assert.equal(can('staff', 'sales.write'), true);
  assert.equal(can('staff', 'sales.price_override'), false);
});
