import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type Database from 'better-sqlite3';
import { POST as uploadRoute } from '@/app/api/files/route';
import { GET as downloadRoute } from '@/app/api/files/[id]/route';
import { appendAudit, createAuditPort, listAudit } from '@/core/audit/audit';
import { createUser, login } from '@/core/auth/login';
import { SESSION_COOKIE } from '@/core/auth/sessions';
import { withTx } from '@/core/db/tx';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { createFilePort, fileRowCount, filesDir, signAccess, storeFile, verifyAccess } from '@/core/files/files';
import { tempDir } from '../helpers/db';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');
const TZ = '2026-12-10T00:00:00.000Z';

interface Fixture {
  sqlite: Database.Database;
  file: string;
  dir: string;
  token: string;
  ownerId: string;
  cleanup(): void;
}

function fixture(): Fixture {
  const work = tempDir('taktis-files-');
  const file = join(work, 'app.db');
  const { openDatabase } = require('@/core/db/client') as typeof import('@/core/db/client');
  const sqlite = openDatabase(file);
  const { runMigrations } = require('@/core/db/migrate') as typeof import('@/core/db/migrate');
  runMigrations(sqlite, { roots: [{ module: 'core', dir: CORE_DIR }], addons: [] });
  sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('business', 'Toko Uji', TZ, TZ);
  const ownerId = createUser(sqlite, {
    businessId: 'business',
    email: 'owner@example.com',
    name: 'Owner',
    password: 'rahasia-owner',
    role: 'owner',
  });
  const session = login(sqlite, 'owner@example.com', 'rahasia-owner');
  if (!session.ok) throw new Error('login failed in fixture');

  process.env.FILES_DIR = join(work, 'files');
  process.env.FILE_SECRET = 'test-secret';
  const previousDb = process.env.DATABASE_URL;
  process.env.DATABASE_URL = file;
  setDatabase(sqlite, file);

  return {
    sqlite,
    file,
    dir: work,
    token: session.token,
    ownerId,
    cleanup() {
      resetDatabase();
      sqlite.close();
      if (previousDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDb;
      delete process.env.FILES_DIR;
      delete process.env.FILE_SECRET;
    },
  };
}

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('audit appends inside the caller transaction and lists by entity', () => {
  const { sqlite, cleanup } = db();
  try {
    withTx(sqlite, (tx) => {
      appendAudit(tx, {
        moduleId: 'core',
        actorUserId: 'user-1',
        action: 'party.create',
        entityType: 'party',
        entityId: 'p-1',
        afterHash: 'abc',
        metadata: { source: 'csv' },
      }, TS);
      appendAudit(tx, {
        moduleId: 'core',
        actorUserId: 'user-1',
        action: 'party.update',
        entityType: 'party',
        entityId: 'p-1',
      }, TS);
    });
    const rows = listAudit(sqlite, { entityType: 'party', entityId: 'p-1' });
    assert.equal(rows.length, 2);
    const created = rows.find((row) => row.action === 'party.create');
    const updated = rows.find((row) => row.action === 'party.update');
    assert.equal(created?.metadata, '{"source":"csv"}');
    assert.equal(created?.after_hash, 'abc');
    assert.equal(updated?.after_hash, null);
    assert.equal(rows.every((row) => row.actor_user_id === 'user-1'), true);
  } finally {
    cleanup();
  }
});

test('the audit port writes with the injected clock', () => {
  const { sqlite, cleanup } = db();
  try {
    const port = createAuditPort(() => TS);
    withTx(sqlite, (tx) => {
      port.append(
        { moduleId: 'core', actorUserId: 'u', action: 'settings.write', entityType: 'business', entityId: 'business' },
        tx,
      );
    });
    const rows = listAudit(sqlite);
    assert.equal(rows[0].created_at, TS.toISOString());
  } finally {
    cleanup();
  }
});

test('storeFile writes under yyyy/mm and records the checksum', () => {
  const f = fixture();
  try {
    const bytes = new Uint8Array(Buffer.from('sku,qty\nA,1\n'));
    const stored = withTx(f.sqlite, (tx) =>
      storeFile(tx, { moduleId: 'core', filename: 'stok.csv', mimeType: 'text/csv', bytes }, { now: new Date('2026-03-04T00:00:00.000Z') }),
    );
    const expected = createHash('sha256').update(bytes).digest('hex');
    assert.equal(stored.checksum, expected);
    assert.equal(stored.size, bytes.byteLength);

    const row = f.sqlite.prepare('SELECT * FROM core_files WHERE id = ?').get(stored.fileId) as {
      path: string;
      checksum: string;
    };
    assert.equal(row.path, join('2026', '03', stored.fileId));
    assert.equal(row.checksum, expected);
    assert.equal(existsSync(join(filesDir(), row.path)), true);
    const months = readdirSync(join(filesDir(), '2026'));
    assert.deepEqual(months, ['03']);
  } finally {
    f.cleanup();
  }
});

test('storeFile rejects a disallowed mime and an oversized file without a row', () => {
  const f = fixture();
  try {
    assert.throws(
      () =>
        withTx(f.sqlite, (tx) =>
          storeFile(tx, { moduleId: 'core', filename: 'x.exe', mimeType: 'application/x-msdownload', bytes: new Uint8Array([1]) }),
        ),
      /unsupported mime/,
    );
    assert.throws(
      () =>
        withTx(f.sqlite, (tx) =>
          storeFile(
            tx,
            { moduleId: 'core', filename: 'big.bin', mimeType: 'text/plain', bytes: new Uint8Array(11) },
            { maxBytes: 10 },
          ),
        ),
      /exceeds/,
    );
    const count = f.sqlite.prepare('SELECT COUNT(*) AS n FROM core_files').get() as { n: number };
    assert.equal(count.n, 0);
  } finally {
    f.cleanup();
  }
});

test('signAccess produces an HMAC that expires and rejects tampering', () => {
  const f = fixture();
  try {
    const bytes = new Uint8Array(Buffer.from('halo'));
    const stored = withTx(f.sqlite, (tx) => storeFile(tx, { moduleId: 'core', filename: 'a.txt', mimeType: 'text/plain', bytes }));
    const signed = signAccess(f.sqlite, stored.fileId, 60, { now: TS });
    const url = new URL(`http://x${signed.url}`);
    const expires = Number(url.searchParams.get('expires'));
    const sig = url.searchParams.get('sig') ?? '';

    assert.equal(verifyAccess(stored.fileId, expires, sig, { now: new Date('2026-12-10T00:00:30.000Z') }), true);
    assert.equal(verifyAccess(stored.fileId, expires, sig, { now: new Date('2026-12-10T00:02:00.000Z') }), false);
    assert.equal(verifyAccess(stored.fileId, expires, sig.slice(0, -1) + (sig.endsWith('a') ? 'b' : 'a'), { now: TS }), false);
    assert.equal(verifyAccess('other', expires, sig, { now: TS }), false);
  } finally {
    f.cleanup();
  }
});

test('the file port returns a reason instead of throwing', async () => {
  const f = fixture();
  try {
    const port = createFilePort(f.sqlite);
    const stored = withTx(f.sqlite, (tx) =>
      port.store({ moduleId: 'core', filename: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2]) }, tx),
    );
    assert.equal(stored.ok, true);
    if (!stored.ok) return;

    const read = await port.read(stored.data.fileId);
    assert.equal(read.ok, true);
    if (read.ok) assert.equal(read.data.bytes.byteLength, 2);

    const missing = await port.read('nope');
    assert.equal(missing.ok, false);
    assert.equal(createFilePort(f.sqlite).store(
      { moduleId: 'core', filename: 'x.exe', mimeType: 'application/x-msdownload', bytes: new Uint8Array([1]) },
      { id: 't', depth: 0, sqlite: f.sqlite },
    ).ok, false);
  } finally {
    f.cleanup();
  }
});

test('the download route returns 403 before any bytes when unauthenticated', async () => {
  const f = fixture();
  try {
    const stored = withTx(f.sqlite, (tx) =>
      storeFile(tx, { moduleId: 'core', filename: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([104, 105]) }),
    );
    const response = await downloadRoute(new Request(`http://localhost/api/files/${stored.fileId}`), {
      params: Promise.resolve({ id: stored.fileId }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('x-checksum-sha256'), null);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  } finally {
    f.cleanup();
  }
});

test('the download route serves a signed url without a session', async () => {
  const f = fixture();
  try {
    const stored = withTx(f.sqlite, (tx) =>
      storeFile(tx, { moduleId: 'core', filename: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([104, 105]) }),
    );
    const signed = signAccess(f.sqlite, stored.fileId, 60);
    const response = await downloadRoute(new Request(`http://localhost${signed.url}`), {
      params: Promise.resolve({ id: stored.fileId }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain');
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([104, 105]));
  } finally {
    f.cleanup();
  }
});

test('the upload route requires a session and accepts a small text file', async () => {
  const f = fixture();
  try {
    const anonymous = await uploadRoute(
      new Request('http://localhost/api/files', { method: 'POST', body: new FormData() }),
    );
    assert.equal(anonymous.status, 403);

    const form = new FormData();
    form.set('moduleId', 'core');
    form.set('file', new File([new Uint8Array([104, 105])], 'catatan.txt', { type: 'text/plain' }));
    const response = await uploadRoute(
      new Request('http://localhost/api/files', {
        method: 'POST',
        headers: { cookie: `${SESSION_COOKIE}=${f.token}` },
        body: form,
      }),
    );
    assert.equal(response.status, 201);
    const payload = (await response.json()) as { fileId: string };
    assert.equal(typeof payload.fileId, 'string');
    assert.equal(typeof fileRowCount(f.sqlite, payload.fileId), 'number');
  } finally {
    f.cleanup();
  }
});
