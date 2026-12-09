import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { withTx } from '@/core/db/tx';
import { storeFile } from '@/core/files/files';
import { addonGate } from '@/core/license/guard';
import { hasAddon, setLicenseState } from '@/core/license/license';
import { createExportPort, exportFullZip, readZipEntries } from '@/core/export/zip';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture(addons: string[] = []) {
  return createTestDb({
    roots: [{ module: 'core', dir: CORE_DIR }],
    addons,
  });
}

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['warehouse', 'sales'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function tables(sqlite: Database.Database): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

test('off: the add-on gate is 404 and no export table exists', () => {
  const { sqlite, cleanup } = fixture();
  try {
    license([]);
    assert.equal(hasAddon('CR-20'), false);
    const gate = addonGate(hasAddon('CR-20'));
    assert.equal(gate.ok, false);
    if (!gate.ok) assert.equal(gate.status, 404);
    assert.equal(tables(sqlite).includes('core_export_runs'), false);

    license(['CR-14']);
    assert.equal(addonGate(hasAddon('CR-20')).ok, false);
  } finally {
    cleanup();
  }
});

test('on: the export applies its migration only', () => {
  const { sqlite, cleanup } = fixture(['CR-20']);
  try {
    license(['CR-20']);
    assert.equal(hasAddon('CR-20'), true);
    assert.equal(tables(sqlite).includes('core_export_runs'), true);
    assert.equal(tables(sqlite).includes('core_ai_usage'), false);
    assert.equal(addonGate(hasAddon('CR-20')).ok, true);
  } finally {
    cleanup();
  }
});

test('a full export contains the database, stored files, and a checksum manifest', () => {
  const { sqlite, cleanup } = fixture(['CR-20']);
  const filesRoot = mkdtempSync(join(tmpdir(), 'taktis-export-files-'));
  const previous = process.env.FILES_DIR;
  process.env.FILES_DIR = filesRoot;
  try {
    const stored = withTx(sqlite, (tx) =>
      storeFile(
        tx,
        {
          moduleId: 'content',
          filename: 'bukti.txt',
          mimeType: 'text/plain',
          bytes: new TextEncoder().encode('bukti transfer'),
        },
        { now: TS, maxBytes: 1024 },
      ),
    );
    const row = sqlite.prepare('SELECT path FROM core_files WHERE id = ?').get(stored.fileId) as { path: string };

    const result = exportFullZip({ sqlite, moduleIds: [], filesRoot, now: TS });
    assert.equal(sha256(result.bytes), result.checksum);
    assert.equal(result.manifest.format, 'taktis-export');

    const entries = readZipEntries(result.bytes);
    assert.ok(entries.has('taktis.db'));
    assert.ok(entries.has('manifest.json'));
    const fileEntry = `files/${row.path.replace(/\\/g, '/')}`;
    assert.ok(entries.has(fileEntry));
    assert.equal(new TextDecoder().decode(entries.get(fileEntry)), 'bukti transfer');

    const database = entries.get('taktis.db') as Uint8Array;
    assert.equal(new TextDecoder().decode(database.subarray(0, 15)), 'SQLite format 3');
    assert.equal(sha256(database), result.manifest.database.sha256);
    const copyDir = mkdtempSync(join(tmpdir(), 'taktis-export-copy-'));
    const copyPath = join(copyDir, 'copy.db');
    writeFileSync(copyPath, database);
    const copy = new Database(copyPath);
    try {
      assert.equal((copy.prepare('SELECT COUNT(*) AS n FROM core_files').get() as { n: number }).n, 1);
    } finally {
      copy.close();
      rmSync(copyDir, { recursive: true, force: true });
    }

    const manifest = JSON.parse(new TextDecoder().decode(entries.get('manifest.json')));
    assert.equal(manifest.files.length, 1);
    assert.equal(manifest.files[0].path, fileEntry);
    assert.equal(manifest.files[0].status, 'included');
    assert.equal(manifest.files[0].sha256, sha256(entries.get(fileEntry) as Uint8Array));
    assert.equal(manifest.files[0].size, 14);
    assert.deepEqual(manifest.moduleIds, []);
  } finally {
    if (previous === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = previous;
    rmSync(filesRoot, { recursive: true, force: true });
    cleanup();
  }
});

test('the ExportPort writes a run row in the caller transaction', () => {
  const { sqlite, cleanup } = fixture(['CR-20']);
  try {
    const port = createExportPort(sqlite);
    const exported = withTx(sqlite, (tx) => port.exportZip({ moduleIds: ['content'] }, tx));
    assert.equal(exported.ok, true, exported.ok ? '' : exported.message);
    if (!exported.ok) return;
    assert.equal(typeof exported.data.checksum, 'string');
    const rows = sqlite.prepare('SELECT * FROM core_export_runs').all() as Array<{
      module_ids: string;
      checksum: string;
      path: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].module_ids, 'content');
    assert.equal(rows[0].path, 'download');
    assert.equal(rows[0].checksum, exported.data.checksum);

    const blank = withTx(sqlite, (tx) => port.exportZip({ moduleIds: [' '] }, tx));
    assert.equal(blank.ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_export_runs').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});
