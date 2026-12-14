import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { issueApiKey, resetRateLimiter, verifyApiKey, RATE_LIMIT_PER_MINUTE } from '@/core/api-keys/keys';
import { manifestPathFor, runBackup, type BackupManifest } from '@/core/backup/backup';
import { restoreBackup } from '@/core/backup/restore';
import { openDatabase } from '@/core/db/client';
import { exportBase, toCsv } from '@/core/export/export';
import { resetLicenseState } from '@/core/license/license';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  resetLicenseState();
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function workDir(): string {
  return mkdtempSync(join(tmpdir(), 'taktis-backup-'));
}

test('a backup produces a readable database and a matching manifest', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  try {
    const result = runBackup({ sqlite, outDir, now: TS });
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;

    const path = join(outDir, result.data.database.path);
    assert.equal(existsSync(path), true);
    assert.equal(result.data.database.bytes, statSync(path).size);
    assert.equal(
      result.data.database.sha256,
      createHash('sha256').update(readFileSync(path)).digest('hex'),
    );

    const manifest = JSON.parse(readFileSync(manifestPathFor(path), 'utf8')) as BackupManifest;
    assert.deepEqual(manifest.database, result.data.database);
    assert.equal(manifest.createdAt, TS.toISOString());

    const copy = openDatabase(path);
    try {
      assert.equal((copy.prepare('SELECT MAX(version) AS n FROM schema_migrations').get() as { n: number }).n, 9);
    } finally {
      copy.close();
    }
  } finally {
    cleanup();
  }
});

test('the manifest covers every stored file', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  const filesDir = workDir();
  try {
    writeFileSync(join(filesDir, 'a.txt'), 'halo');
    writeFileSync(join(filesDir, 'b.txt'), 'dunia');
    const result = runBackup({ sqlite, outDir, filesDir, now: TS });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.data.files.map((file) => file.path),
      ['a.txt', 'b.txt'],
    );
    assert.ok(result.data.filesDigest);
  } finally {
    cleanup();
  }
});

test('restore into a fresh path opens the copy and passes health', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  try {
    const backup = runBackup({ sqlite, outDir, now: TS });
    assert.equal(backup.ok, true);
    if (!backup.ok) return;
    const target = join(workDir(), 'restored.db');

    const restored = restoreBackup({
      backupPath: join(outDir, backup.data.database.path),
      targetPath: target,
    });
    assert.equal(restored.ok, true, restored.ok ? '' : restored.message);
    if (restored.ok) {
      assert.equal(restored.data.health.ok, true);
      assert.equal(restored.data.health.status, 'degraded');
      assert.equal(restored.data.health.migrations[0].version, 9);
    }

    const again = restoreBackup({ backupPath: join(outDir, backup.data.database.path), targetPath: target });
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.reason, 'conflict');
  } finally {
    cleanup();
  }
});

test('a checksum mismatch refuses the restore', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  try {
    const backup = runBackup({ sqlite, outDir, now: TS });
    assert.equal(backup.ok, true);
    if (!backup.ok) return;
    const path = join(outDir, backup.data.database.path);
    writeFileSync(path, 'corrupted');
    const restored = restoreBackup({ backupPath: path, targetPath: join(workDir(), 'x.db') });
    assert.equal(restored.ok, false);
    if (!restored.ok) assert.equal(restored.reason, 'conflict');
  } finally {
    cleanup();
  }
});

test('a failed backup alerts the owner instead of failing silently', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  const alerts: Array<{ condition: string; title: string }> = [];
  try {
    sqlite.close();
    const result = runBackup({
      sqlite,
      outDir,
      now: TS,
      notify: (alert) => alerts.push({ condition: alert.condition, title: alert.title }),
    });
    assert.equal(result.ok, false);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].condition, 'backup_failed');
    assert.equal(alerts[0].title, 'Backup gagal');
  } finally {
    cleanup();
  }
});

test('an API key is shown once and only its hash is stored', () => {
  const { sqlite, cleanup } = db();
  try {
    const issued = issueApiKey(sqlite, { id: 'key-1', moduleScope: 'warehouse', label: 'POS' }, TS);
    assert.match(issued.secret, /^tk_[A-Za-z0-9_-]{43}$/);
    const row = sqlite.prepare('SELECT key_hash, module_scope FROM core_api_keys WHERE id = ?').get('key-1') as {
      key_hash: string;
      module_scope: string;
    };
    assert.notEqual(row.key_hash, issued.secret);
    assert.equal(row.key_hash, createHash('sha256').update(issued.secret).digest('hex'));
    assert.equal(row.module_scope, 'warehouse');
    assert.equal(JSON.stringify(row).includes(issued.secret), false);
  } finally {
    cleanup();
  }
});

test('a wrong scope returns 403 and never touches the key', () => {
  const { sqlite, cleanup } = db();
  try {
    resetRateLimiter();
    const issued = issueApiKey(sqlite, { id: 'key-1', moduleScope: 'warehouse', label: 'POS' }, TS);
    const denied = verifyApiKey(sqlite, issued.secret, 'sales', TS);
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.status, 403);
    const row = sqlite.prepare('SELECT last_used_at FROM core_api_keys WHERE id = ?').get('key-1') as {
      last_used_at: string | null;
    };
    assert.equal(row.last_used_at, null);

    const allowed = verifyApiKey(sqlite, issued.secret, 'warehouse', TS);
    assert.equal(allowed.ok, true);

    const unknown = verifyApiKey(sqlite, 'tk_not-a-real-key', 'warehouse', TS);
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.status, 401);
  } finally {
    cleanup();
  }
});

test('the rate limit returns 429 on the request after the window budget', () => {
  const { sqlite, cleanup } = db();
  try {
    resetRateLimiter();
    const issued = issueApiKey(sqlite, { id: 'key-1', moduleScope: 'warehouse', label: 'POS' }, TS);
    for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i += 1) {
      assert.equal(verifyApiKey(sqlite, issued.secret, 'warehouse', TS).ok, true);
    }
    const limited = verifyApiKey(sqlite, issued.secret, 'warehouse', TS);
    assert.equal(limited.ok, false);
    if (!limited.ok) assert.equal(limited.status, 429);

    const later = new Date(TS.getTime() + 61_000);
    assert.equal(verifyApiKey(sqlite, issued.secret, 'warehouse', later).ok, true);
  } finally {
    resetRateLimiter();
    cleanup();
  }
});

test('the CSV is valid UTF-8 with a header and RFC 4180 quoting', () => {
  const csv = toCsv([
    { nama: 'Kain Batik, Halus', qty: 2, catatan: 'kata "kunci"' },
    { nama: 'Kaos Polos', qty: 0, catatan: null },
  ]);
  assert.equal(csv.split('\n')[0], 'nama,qty,catatan');
  assert.match(csv, /"Kain Batik, Halus",2,"kata ""kunci"""/);
  assert.equal(csv.endsWith('\n'), true);
  assert.equal(Buffer.from(csv, 'utf8').toString('utf8'), csv);

  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(csv, 'utf8'));
  assert.equal(decoded, csv);
});

test('base export writes the SQLite copy plus one CSV per module', () => {
  const { sqlite, cleanup } = db();
  const outDir = workDir();
  try {
    const result = exportBase({
      sqlite,
      outDir,
      modules: {
        warehouse: () => [{ sku: 'K-1', nama: 'Kain', stok: 3 }],
        sales: () => [],
      },
    });
    assert.equal(existsSync(result.database), true);
    assert.deepEqual(
      result.csvFiles.map((file) => file.split('/').pop()),
      ['sales.csv', 'warehouse.csv'],
    );
    assert.equal(readFileSync(result.csvFiles[1], 'utf8'), 'sku,nama,stok\nK-1,Kain,3\n');
    assert.equal(readFileSync(result.csvFiles[0], 'utf8'), '\n');

    const copy = openDatabase(result.database);
    try {
      assert.equal((copy.prepare('SELECT MAX(version) AS n FROM schema_migrations').get() as { n: number }).n, 9);
    } finally {
      copy.close();
    }
  } finally {
    cleanup();
  }
});
