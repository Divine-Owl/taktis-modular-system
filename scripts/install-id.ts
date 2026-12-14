import { resolve } from 'node:path';
import { openDatabase } from '../src/core/db/client';
import { getOrCreateInstallId, resolveDataDir } from '../src/core/license/install-id';

function main(): void {
  const databasePath = resolve(process.env.DATABASE_URL ?? './taktis.db');
  const sqlite = openDatabase(databasePath);
  try {
    const dataDir = resolveDataDir(sqlite);
    const id = getOrCreateInstallId(sqlite, dataDir);
    console.log(id);
  } finally {
    sqlite.close();
  }
}

main();
