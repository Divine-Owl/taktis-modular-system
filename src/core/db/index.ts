import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';

const dbPath = process.env.DATABASE_URL ?? './taktis.db';
const sqlite = new Database(dbPath);

// Optimize SQLite for concurrent reads + safe queued writes on client VPS
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('busy_timeout = 5000');
sqlite.pragma('foreign_keys = ON');

export const db = drizzle(sqlite);
export { sqlite };
