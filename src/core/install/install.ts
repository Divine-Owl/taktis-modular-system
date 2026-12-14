import type Database from 'better-sqlite3';
import { runMigrations, type MigrationRoot } from '../db/migrate';
import type { ModuleManifest } from '../manifest/types';
import { getEnabledModules } from '../modules/registry';

export interface InstallInput {
  manifest: ModuleManifest;
  dir: string;
  licenseId: string | null;
  addons?: string[];
  now?: Date;
}

export interface InstallResult {
  ok: boolean;
  applied: string[];
  skipped: string[];
  error?: string;
}

/** Non-core modules named in `requires` that are not installed yet. */
export function missingRequirements(manifest: ModuleManifest, installed: readonly string[]): string[] {
  const present = new Set(installed);
  return manifest.requires.filter((entry) => entry.id !== 'core' && !present.has(entry.id)).map((entry) => entry.id);
}

/**
 * Applies base migrations and records the install in one transaction. Add-on
 * migrations run only when their id is licensed. A failure rolls back both the
 * schema and the install row.
 */
export function installModule(sqlite: Database.Database, input: InstallInput): InstallResult {
  const now = input.now ?? new Date();
  const missing = missingRequirements(input.manifest, installedModules(sqlite));
  if (missing.length > 0) {
    return {
      ok: false,
      applied: [],
      skipped: [],
      error: `${input.manifest.id} requires module(s) installed first: ${missing.join(', ')}`,
    };
  }
  const roots: MigrationRoot[] = [{ module: input.manifest.id, dir: input.dir }];
  let applied: string[] = [];
  let skipped: string[] = [];

  try {
    sqlite.transaction(() => {
      const result = runMigrations(sqlite, { roots, addons: input.addons ?? [] });
      applied = result.applied;
      skipped = result.skipped;
      sqlite
        .prepare(
          `INSERT INTO core_module_installs (module_id, version, schema_version, license_id, core_version, installed_at, active)
           VALUES (?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT(module_id) DO UPDATE SET version = excluded.version, schema_version = excluded.schema_version,
             license_id = excluded.license_id, core_version = excluded.core_version, installed_at = excluded.installed_at, active = 1`,
        )
        .run(
          input.manifest.id,
          input.manifest.version,
          input.manifest.schemaVersion,
          input.licenseId,
          input.manifest.builtForCore,
          now.toISOString(),
        );
    })();
  } catch (error) {
    return { ok: false, applied: [], skipped: [], error: error instanceof Error ? error.message : 'install failed' };
  }

  return { ok: true, applied, skipped };
}

export function activateAddon(
  sqlite: Database.Database,
  input: { moduleId: string; dir: string; addonId: string; licenseId: string; now?: Date },
): InstallResult {
  const now = input.now ?? new Date();
  let applied: string[] = [];
  let skipped: string[] = [];
  try {
    sqlite.transaction(() => {
      const result = runMigrations(sqlite, { roots: [{ module: input.moduleId, dir: input.dir }], addons: [input.addonId] });
      applied = result.applied;
      skipped = result.skipped;
      sqlite
        .prepare('UPDATE core_licenses SET addon_ids = ?, verified_at = ? WHERE license_id = ?')
        .run(JSON.stringify([input.addonId]), now.toISOString(), input.licenseId);
    })();
  } catch (error) {
    return { ok: false, applied: [], skipped: [], error: error instanceof Error ? error.message : 'activation failed' };
  }
  return { ok: true, applied, skipped };
}

export function recordLicense(sqlite: Database.Database, claims: { licenseId: string; modules: string[]; addons: string[]; issuedAt: string; expiresAt: string | null }, now = new Date()): void {
  sqlite
    .prepare(
      `INSERT INTO core_licenses (license_id, module_ids, addon_ids, issued_at, expires_at, verified_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(license_id) DO UPDATE SET module_ids = excluded.module_ids, addon_ids = excluded.addon_ids,
         expires_at = excluded.expires_at, verified_at = excluded.verified_at`,
    )
    .run(claims.licenseId, JSON.stringify(claims.modules), JSON.stringify(claims.addons), claims.issuedAt, claims.expiresAt, now.toISOString());
}

export function installedModules(sqlite: Database.Database): string[] {
  const enabled = new Set<string>(getEnabledModules());
  return (sqlite.prepare('SELECT module_id FROM core_module_installs WHERE active = 1 ORDER BY module_id').all() as Array<{
    module_id: string;
  }>)
    .map((row) => row.module_id)
    .filter((id) => enabled.has(id));
}
