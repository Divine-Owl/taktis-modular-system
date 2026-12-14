import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { DEFAULT_MIN_STOCK, type LocationRow } from './schema';

export const DEFAULT_LOCATION_ID = 'loc-utama';
export const DEFAULT_LOCATION_NAME = 'Gudang Utama';

/** Inserts the base location once. Boot and install may both call it. */
export function ensureDefaultLocation(sqlite: Database.Database, now = new Date()): LocationRow {
  const existing = sqlite.prepare('SELECT * FROM wh_locations WHERE id = ?').get(DEFAULT_LOCATION_ID) as
    | LocationRow
    | undefined;
  if (existing) return existing;
  const ts = now.toISOString();
  sqlite
    .prepare('INSERT INTO wh_locations (id, name, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
    .run(DEFAULT_LOCATION_ID, DEFAULT_LOCATION_NAME, ts, ts);
  return sqlite.prepare('SELECT * FROM wh_locations WHERE id = ?').get(DEFAULT_LOCATION_ID) as LocationRow;
}

/** One level row per active product, zero quantities, idempotent. */
export function ensureLevels(sqlite: Database.Database, locationId: string, now = new Date()): number {
  const result = sqlite
    .prepare(
      `INSERT INTO wh_stock_levels (location_id, product_id, on_hand, reserved, min_stock, updated_at)
       SELECT ?, id, 0, 0, ?, ? FROM core_products WHERE active = 1
       ON CONFLICT(location_id, product_id) DO NOTHING`,
    )
    .run(locationId, DEFAULT_MIN_STOCK, now.toISOString());
  return result.changes;
}

export function listLocations(sqlite: Database.Database, activeOnly = true): LocationRow[] {
  const sql = activeOnly
    ? 'SELECT * FROM wh_locations WHERE active = 1 ORDER BY created_at, id'
    : 'SELECT * FROM wh_locations ORDER BY created_at, id';
  return sqlite.prepare(sql).all() as LocationRow[];
}

export function defaultLocation(sqlite: Database.Database): LocationRow | null {
  return (sqlite.prepare('SELECT * FROM wh_locations WHERE active = 1 ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at, id LIMIT 1').get(DEFAULT_LOCATION_ID) as
    | LocationRow
    | undefined) ?? null;
}

export function findLocation(sqlite: Database.Database, locationId: string): LocationRow | null {
  return (sqlite.prepare('SELECT * FROM wh_locations WHERE id = ?').get(locationId) as LocationRow | undefined) ?? null;
}

/** A second location is a row plus level rows, never a schema change. */
export function createLocation(sqlite: Database.Database, input: { name: string }, now = new Date()): LocationRow {
  const name = input.name.trim();
  if (name === '') throw new Error('location name is required');
  const id = randomUUID();
  const ts = now.toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare('INSERT INTO wh_locations (id, name, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
      .run(id, name, ts, ts);
    tx.sqlite
      .prepare(
        `INSERT INTO wh_stock_levels (location_id, product_id, on_hand, reserved, min_stock, updated_at)
         SELECT ?, id, 0, 0, ?, ? FROM core_products WHERE active = 1`,
      )
      .run(id, DEFAULT_MIN_STOCK, ts);
  });
  return findLocation(sqlite, id) as LocationRow;
}
