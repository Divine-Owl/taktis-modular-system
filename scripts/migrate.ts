import Database from 'better-sqlite3';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSchemaVersion, runMigrations, type MigrationRoot } from '@/core/db/migrate';

const root = resolve(import.meta.dirname, '..');
const dbPath = process.env.DATABASE_URL ?? join(root, 'taktis.db');
const addons = (process.env.TAKTIS_ADDONS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const drizzleDir = join(root, 'drizzle');
const roots: MigrationRoot[] = existsSync(drizzleDir)
  ? readdirSync(drizzleDir)
      .filter((name) => statSync(join(drizzleDir, name)).isDirectory())
      .map((module) => ({ module, dir: join(drizzleDir, module) }))
  : [];

const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('foreign_keys = ON');

const result = runMigrations(sqlite, { roots, addons });
const version = getSchemaVersion(sqlite);
sqlite.close();

console.log(`db:migrate ${dbPath}`);
console.log(`applied ${result.applied.length}: ${result.applied.join(', ') || '-'}`);
console.log(`skipped ${result.skipped.length}: ${result.skipped.join(', ') || '-'}`);
console.log(`schemaVersion ${version}`);
