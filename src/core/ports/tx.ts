import type Database from 'better-sqlite3';

/**
 * Handle passed as the last argument of every mutating port.
 * A port joins the caller's transaction and never calls BEGIN or COMMIT.
 */
export interface Tx {
  readonly id: string;
  readonly depth: number;
  readonly sqlite: Database.Database;
}
