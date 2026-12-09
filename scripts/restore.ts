import { resolve } from 'node:path';
import { restoreBackup } from '../src/core/backup/restore';

function main(): void {
  const backupPath = process.argv[2];
  const targetPath = process.argv[3];
  if (!backupPath || !targetPath) {
    console.error('usage: npm run restore -- <backup.db> <fresh.db>');
    process.exitCode = 2;
    return;
  }
  const result = restoreBackup({ backupPath: resolve(backupPath), targetPath: resolve(targetPath) });
  if (!result.ok) {
    console.error(`restore failed: ${result.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`restore: ok, health status ${result.data.health.status}`);
}

if (process.env.TAKTIS_RESTORE_CLI === '1') main();
