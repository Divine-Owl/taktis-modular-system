import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';

export interface MigrationRoot {
  module: string;
  dir: string;
}

export interface MigrationRunOptions {
  roots: MigrationRoot[];
  addons?: string[];
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export interface ModuleVersion {
  module: string;
  version: number;
}

const ADDON_PATTERN = /^\s*--\s*addon:\s*([A-Za-z0-9-]+)\s*$/m;

function readVersion(file: string): number {
  const match = /^(\d+)_/.exec(file);
  if (!match) throw new Error(`migration filename must start with a number: ${file}`);
  return Number(match[1]);
}

function ensureTable(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      module TEXT NOT NULL,
      version INTEGER NOT NULL,
      name TEXT NOT NULL,
      addon TEXT,
      applied_at TEXT NOT NULL,
      PRIMARY KEY (module, version)
    )
  `);
}

function appliedVersions(sqlite: Database.Database, module: string): Set<number> {
  const rows = sqlite.prepare('SELECT version FROM schema_migrations WHERE module = ?').all(module) as Array<{
    version: number;
  }>;
  return new Set(rows.map((r) => r.version));
}

export function runMigrations(sqlite: Database.Database, options: MigrationRunOptions): MigrationRunResult {
  const addons = new Set(options.addons ?? []);
  const applied: string[] = [];
  const skipped: string[] = [];

  ensureTable(sqlite);

  const insert = sqlite.prepare(
    'INSERT INTO schema_migrations (module, version, name, addon, applied_at) VALUES (?, ?, ?, ?, ?)',
  );

  for (const root of options.roots) {
    let files: string[];
    try {
      files = readdirSync(root.dir).filter((f) => f.endsWith('.sql'));
    } catch {
      continue;
    }
    files.sort((a, b) => readVersion(a) - readVersion(b));
    const done = appliedVersions(sqlite, root.module);

    for (const file of files) {
      const version = readVersion(file);
      const sql = readFileSync(join(root.dir, file), 'utf8');
      const addon = ADDON_PATTERN.exec(sql)?.[1] ?? null;
      const label = `${root.module}/${file}`;

      if (addon && !addons.has(addon)) {
        skipped.push(label);
        continue;
      }
      if (done.has(version)) continue;

      const apply = sqlite.transaction(() => {
        sqlite.exec(sql);
        insert.run(root.module, version, file, addon, new Date().toISOString());
      });
      apply();
      applied.push(label);
    }
  }

  return { applied, skipped };
}

export function getModuleVersions(sqlite: Database.Database): ModuleVersion[] {
  ensureTable(sqlite);
  return sqlite
    .prepare('SELECT module, MAX(version) AS version FROM schema_migrations GROUP BY module ORDER BY module')
    .all() as ModuleVersion[];
}

export function getSchemaVersion(sqlite: Database.Database): number {
  ensureTable(sqlite);
  const row = sqlite.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
    version: number | null;
  };
  return row.version ?? 0;
}
