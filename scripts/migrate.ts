import Database from 'better-sqlite3';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSchemaVersion, runMigrations, type MigrationRoot } from '@/core/db/migrate';
import { installModule } from '@/core/install/install';
import type { ModuleManifest } from '@/core/manifest/types';
import { manifest as chatbotManifest } from '@/modules/chatbot/manifest';
import { manifest as contentManifest } from '@/modules/content/manifest';
import { manifest as crmManifest } from '@/modules/crm/manifest';
import { manifest as productionManifest } from '@/modules/production/manifest';
import { manifest as salesManifest } from '@/modules/sales/manifest';
import { manifest as warehouseManifest } from '@/modules/warehouse/manifest';

const root = resolve(import.meta.dirname, '..');
const dbPath = process.env.DATABASE_URL ?? join(root, 'taktis.db');
const addons = (process.env.TAKTIS_ADDONS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const requested = (process.env.TAKTIS_MODULES ?? 'warehouse,sales')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const licenseId = process.env.TAKTIS_LICENSE_ID ?? null;

const manifests = new Map<string, ModuleManifest>(
  [warehouseManifest, productionManifest, salesManifest, contentManifest, crmManifest, chatbotManifest].map(
    (manifest) => [manifest.id, manifest],
  ),
);

const drizzleDir = join(root, 'drizzle');
const roots: MigrationRoot[] = existsSync(drizzleDir)
  ? readdirSync(drizzleDir)
      .filter((name) => statSync(join(drizzleDir, name)).isDirectory())
      .map((module) => ({ module, dir: join(drizzleDir, module) }))
  : [];

/** Install rows are recorded in dependency order so `requires` sees its target. */
function orderModules(ids: string[]): string[] {
  const remaining = new Set(ids);
  const ordered: string[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter((id) => {
      const manifest = manifests.get(id);
      return !manifest || manifest.requires.every((entry) => entry.id === 'core' || !remaining.has(entry.id));
    });
    if (ready.length === 0) {
      throw new Error(`circular module requirements among: ${[...remaining].join(', ')}`);
    }
    for (const id of ready) {
      remaining.delete(id);
      ordered.push(id);
    }
  }
  return ordered;
}

const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('foreign_keys = ON');

const result = runMigrations(sqlite, { roots, addons });

const unknown = requested.filter((id) => !manifests.has(id));
for (const id of unknown) {
  console.warn(`db:migrate skipped unknown module "${id}"`);
}

const installed: string[] = [];
for (const id of orderModules(requested.filter((id) => manifests.has(id)))) {
  const manifest = manifests.get(id) as ModuleManifest;
  const dir = join(drizzleDir, id);
  const record = installModule(sqlite, { manifest, dir, licenseId, addons });
  if (!record.ok) {
    console.error(`db:migrate install ${id} failed: ${record.error}`);
    process.exitCode = 1;
    continue;
  }
  installed.push(id);
}

const version = getSchemaVersion(sqlite);
sqlite.close();

console.log(`db:migrate ${dbPath}`);
console.log(`applied ${result.applied.length}: ${result.applied.join(', ') || '-'}`);
console.log(`skipped ${result.skipped.length}: ${result.skipped.join(', ') || '-'}`);
console.log(`installed ${installed.length}: ${installed.join(', ') || '-'}`);
console.log(`schemaVersion ${version}`);
