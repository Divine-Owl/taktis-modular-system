import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type Database from 'better-sqlite3';
import type { Alert } from '../notifications/notifications';
import { fail, ok, type PortResult } from '../ports/result';

export interface BackedUpFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface BackupManifest {
  createdAt: string;
  database: BackedUpFile;
  files: BackedUpFile[];
  filesDigest: string | null;
}

export interface BackupOptions {
  sqlite: Database.Database;
  outDir: string;
  filesDir?: string | null;
  now?: Date;
  notify?: (alert: Alert) => void;
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function listFiles(root: string): BackedUpFile[] {
  if (!existsSync(root)) return [];
  const out: BackedUpFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const path = full.slice(root.length + 1).replace(/\\/g, '/');
        out.push({ path, bytes: statSync(full).size, sha256: sha256File(full) });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function manifestPathFor(databasePath: string): string {
  return `${databasePath}.manifest.json`;
}

/**
 * CR-17: VACUUM INTO a dated copy, then a manifest with size and SHA-256 for
 * the database and for every stored file. A failure raises the owner alert and
 * leaves no manifest behind.
 */
export function runBackup(options: BackupOptions): PortResult<BackupManifest> {
  const now = options.now ?? new Date();
  const outDir = resolve(options.outDir);
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const target = join(outDir, `taktis-${stamp}.db`);
  const manifestPath = manifestPathFor(target);

  try {
    mkdirSync(outDir, { recursive: true });
    options.sqlite.exec(`VACUUM INTO ${sqlString(target)}`);
    const database: BackedUpFile = {
      path: basename(target),
      bytes: statSync(target).size,
      sha256: sha256File(target),
    };
    const files = options.filesDir ? listFiles(resolve(options.filesDir)) : [];
    const filesDigest =
      files.length === 0
        ? null
        : createHash('sha256')
            .update(files.map((file) => `${file.path}\0${file.sha256}`).join('\n'))
            .digest('hex');

    const manifest: BackupManifest = { createdAt: now.toISOString(), database, files, filesDigest };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return ok(manifest);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'backup failed';
    options.notify?.({
      condition: 'backup_failed',
      conditionKey: 'core:backup',
      title: 'Backup gagal',
      body: message,
    });
    return fail('unavailable', message);
  }
}
