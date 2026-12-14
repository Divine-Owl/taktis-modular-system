import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { getOrCreateInstallId } from '@/core/license/install-id';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

test('getOrCreateInstallId creates a UUID in core_meta, mirrors to <dataDir>/install-id, and is idempotent', () => {
  const { sqlite, cleanup } = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  const dataDir = mkdtempSync(join(tmpdir(), 'taktis-install-id-'));
  try {
    const first = getOrCreateInstallId(sqlite, dataDir);
    assert.match(first, UUID_RE);

    const row = sqlite.prepare("SELECT value FROM core_meta WHERE key = 'install_id'").get() as
      | { value: string }
      | undefined;
    assert.equal(row?.value, first);

    const filePath = join(dataDir, 'install-id');
    assert.equal(existsSync(filePath), true);
    assert.equal(readFileSync(filePath, 'utf8').trim(), first);

    const second = getOrCreateInstallId(sqlite, dataDir);
    assert.equal(second, first);

    // Survives file removal (e.g. DB restore) by re-mirroring from core_meta
    rmSync(filePath);
    const third = getOrCreateInstallId(sqlite, dataDir);
    assert.equal(third, first);
    assert.equal(readFileSync(filePath, 'utf8').trim(), first);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    cleanup();
  }
});

test('scripts/install-id.ts prints the persistent installId', () => {
  const { sqlite, cleanup } = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  const dataDir = mkdtempSync(join(tmpdir(), 'taktis-install-cli-'));
  const dbPath = sqlite.name;
  sqlite.close();
  try {
    const root = join(import.meta.dirname, '../..');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_OPTIONS: '',
      DATABASE_URL: dbPath,
      DATA_DIR: dataDir,
    };
    delete env.NODE_TEST_CONTEXT;

    const first = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/install-id.ts')], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(first.status, 0, first.stderr);
    const id1 = first.stdout.trim();
    assert.match(id1, UUID_RE);

    const second = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/install-id.ts')], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), id1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    cleanup();
  }
});
