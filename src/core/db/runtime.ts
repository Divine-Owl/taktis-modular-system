import type Database from 'better-sqlite3';
import { openDatabase } from './client';

let cached: { path: string; sqlite: Database.Database } | null = null;

export function getDatabase(): Database.Database {
  const path = process.env.DATABASE_URL ?? './taktis.db';
  if (!cached || cached.path !== path) {
    cached?.sqlite.close();
    cached = { path, sqlite: openDatabase(path) };
  }
  return cached.sqlite;
}

export function setDatabase(sqlite: Database.Database, path: string): void {
  cached?.sqlite.close();
  cached = { path, sqlite };
}

export function resetDatabase(): void {
  cached?.sqlite.close();
  cached = null;
}
