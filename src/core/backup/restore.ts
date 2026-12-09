import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { openDatabase } from '../db/client';
import { healthReport, type HealthReport } from '../dashboard/health';
import { fail, ok, type PortResult } from '../ports/result';
import { manifestPathFor, type BackupManifest } from './backup';

export interface RestoreOptions {
  backupPath: string;
  targetPath: string;
  verifyManifest?: boolean;
}

export interface RestoreResult {
  health: HealthReport;
}

/**
 * CR-17: restore copies the backup to a fresh path, checks the recorded
 * SHA-256 when a manifest is present, and opens the copy to prove health
 * before the caller swaps it in.
 */
export function restoreBackup(options: RestoreOptions): PortResult<RestoreResult> {
  if (!existsSync(options.backupPath)) return fail('unavailable', 'backup file not found');
  if (existsSync(options.targetPath)) return fail('conflict', 'restore target already exists');

  if (options.verifyManifest !== false) {
    const manifestPath = manifestPathFor(options.backupPath);
    if (existsSync(manifestPath)) {
      let manifest: BackupManifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BackupManifest;
      } catch {
        return fail('unavailable', 'backup manifest is unreadable');
      }
      const digest = createHash('sha256').update(readFileSync(options.backupPath)).digest('hex');
      if (digest !== manifest.database.sha256) return fail('conflict', 'backup checksum mismatch');
    }
  }

  try {
    copyFileSync(options.backupPath, options.targetPath);
  } catch (error) {
    return fail('unavailable', error instanceof Error ? error.message : 'restore copy failed');
  }

  const sqlite = openDatabase(options.targetPath);
  try {
    const health = healthReport(sqlite);
    if (!health.ok) return fail('unavailable', 'restored database is not readable');
    return ok({ health });
  } finally {
    sqlite.close();
  }
}
