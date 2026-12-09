import Database from 'better-sqlite3';

export function openDatabase(path: string): Database.Database {
  const sqlite = new Database(path);
  applyPragmas(sqlite);
  return sqlite;
}

export function applyPragmas(sqlite: Database.Database): void {
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('cache_size = -32000');
  sqlite.pragma('mmap_size = 134217728');
}
