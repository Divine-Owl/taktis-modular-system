import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type Database from 'better-sqlite3';

const INSTALL_ID_KEY = 'install_id';
const INSTALL_ID_FILENAME = 'install-id';

export function resolveDataDir(sqlite?: Database.Database): string {
  if (process.env.DATA_DIR) return resolve(process.env.DATA_DIR);
  if (process.env.LICENSE_PATH) return dirname(resolve(process.env.LICENSE_PATH));
  if (process.env.DATABASE_URL) return dirname(resolve(process.env.DATABASE_URL));
  if (sqlite && sqlite.name && sqlite.name !== ':memory:') return dirname(resolve(sqlite.name));
  return resolve('./data');
}

export function getOrCreateInstallId(sqlite: Database.Database, dataDir: string): string {
  const existing = sqlite
    .prepare('SELECT value FROM core_meta WHERE key = ?')
    .get(INSTALL_ID_KEY) as { value: string } | undefined;

  if (!existing) {
    const generated = randomUUID();
    const now = new Date().toISOString();
    sqlite
      .prepare(
        'INSERT INTO core_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
      )
      .run(INSTALL_ID_KEY, generated, now);
  }

  const row = sqlite
    .prepare('SELECT value FROM core_meta WHERE key = ?')
    .get(INSTALL_ID_KEY) as { value: string };
  const finalId = row.value;

  const filePath = join(dataDir, INSTALL_ID_FILENAME);
  const needsWrite =
    !existsSync(filePath) || readFileSync(filePath, 'utf8').trim() !== finalId;
  if (needsWrite) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(filePath, `${finalId}\n`, 'utf8');
  }

  return finalId;
}
