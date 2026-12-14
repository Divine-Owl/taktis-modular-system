import type Database from 'better-sqlite3';
import { currentLicense } from '../license/license';
import { isReadOnly, readOnlyReasonOf } from '../license/guard';
import { CORE_VERSION } from '../license/public-key';

export interface MigrationState {
  module: string;
  version: number;
}

export interface IntegrationState {
  provider: string;
  status: string;
  lastCheckAt: string | null;
}

export interface HealthReport {
  ok: boolean;
  status: 'ok' | 'degraded' | 'error';
  version: string;
  db: { ok: boolean; error?: string };
  migrations: MigrationState[];
  installedModules: string[];
  license: { valid: boolean; reason: string; readOnly: boolean };
  schema: { readOnly: boolean; reason: string | null };
  worker: { lastSeenAt: string | null; ageSeconds: number | null };
  integrations: IntegrationState[];
}

function pair(sqlite: Database.Database, sql: string, params: unknown[] = []): unknown[] {
  try {
    return sqlite.prepare(sql).all(...params) as unknown[];
  } catch {
    return [];
  }
}

/**
 * CR-01: db, migration version, installed modules, license, worker heartbeat,
 * integration status. An optional integration being down degrades the report
 * but never fails it; only an unusable database is an error.
 */
export function healthReport(sqlite: Database.Database, now = new Date(), installId?: string): HealthReport {
  let db: HealthReport['db'] = { ok: true };
  try {
    sqlite.prepare('SELECT 1').get();
  } catch (error) {
    db = { ok: false, error: error instanceof Error ? error.message : 'database unavailable' };
  }

  const migrations = db.ok
    ? (pair(sqlite, 'SELECT module, MAX(version) AS version FROM schema_migrations GROUP BY module ORDER BY module') as MigrationState[])
    : [];
  const installedModules = db.ok
    ? (
        pair(sqlite, 'SELECT module_id FROM core_module_installs WHERE active = 1 ORDER BY module_id') as Array<{
          module_id: string;
        }>
      ).map((row) => row.module_id)
    : [];
  const integrations = db.ok
    ? (
        pair(sqlite, 'SELECT provider, status, last_check_at FROM core_integrations ORDER BY provider') as Array<{
          provider: string;
          status: string;
          last_check_at: string | null;
        }>
      ).map((row) => ({ provider: row.provider, status: row.status, lastCheckAt: row.last_check_at }))
    : [];

  const beat = db.ok
    ? (pair(sqlite, 'SELECT last_seen_at FROM core_worker_heartbeat WHERE id = ?', ['worker']) as Array<{
        last_seen_at: string;
      }>)[0]
    : undefined;
  const lastSeenAt = beat?.last_seen_at ?? null;
  const ageSeconds =
    lastSeenAt === null ? null : Math.max(0, Math.floor((now.getTime() - new Date(lastSeenAt).getTime()) / 1000));

  const license = currentLicense(installId);
  const schemaReadOnly = isReadOnly();
  const degraded =
    schemaReadOnly || !license.valid || integrations.some((integration) => integration.status === 'degraded');

  return {
    ok: db.ok,
    status: db.ok ? (degraded ? 'degraded' : 'ok') : 'error',
    version: CORE_VERSION,
    db,
    migrations,
    installedModules,
    license: { valid: license.valid, reason: license.reason, readOnly: license.readOnly },
    schema: { readOnly: schemaReadOnly, reason: readOnlyReasonOf() },
    worker: { lastSeenAt, ageSeconds },
    integrations,
  };
}
