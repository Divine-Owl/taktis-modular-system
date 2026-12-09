import { resolve } from 'node:path';
import { openDatabase } from '../src/core/db/client';
import { runBackup } from '../src/core/backup/backup';

function main(): void {
  const databasePath = resolve(process.env.DATABASE_URL ?? './taktis.db');
  const outDir = resolve(process.env.BACKUP_DIR ?? './backups');
  const filesDir = process.env.FILES_DIR ? resolve(process.env.FILES_DIR) : null;
  const sqlite = openDatabase(databasePath);
  try {
    const result = runBackup({
      sqlite,
      outDir,
      filesDir,
      notify: (alert) => console.error(`[backup] ${alert.title}: ${alert.body}`),
    });
    if (!result.ok) {
      console.error(`backup failed: ${result.message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`backup: ${result.data.database.path} (${result.data.database.bytes} bytes)`);
  } finally {
    sqlite.close();
  }
}

if (process.env.TAKTIS_BACKUP_CLI === '1') main();
