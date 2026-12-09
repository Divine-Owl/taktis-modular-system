import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations, type MigrationRoot } from '@/core/db/migrate';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/migrations');

export interface TestDb {
  sqlite: Database.Database;
  file: string;
  dir: string;
  cleanup(): void;
}

export interface TestDbOptions {
  roots?: MigrationRoot[];
  addons?: string[];
}

export function tempDir(prefix = 'taktis-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function copyFixtures(): string {
  const dir = tempDir('taktis-migrations-');
  cpSync(FIXTURES, dir, { recursive: true });
  return dir;
}

export function createTestDb(options: TestDbOptions = {}): TestDb {
  const dir = tempDir('taktis-db-');
  const file = join(dir, 'test.db');
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');

  const roots = options.roots ?? [{ module: 'test', dir: FIXTURES }];
  runMigrations(sqlite, { roots, addons: options.addons });

  return {
    sqlite,
    file,
    dir,
    cleanup() {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
