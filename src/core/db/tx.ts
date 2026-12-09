import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Tx } from '../ports/tx';

export type { Tx };

interface ActiveTransaction {
  id: string;
  depth: number;
}

const active = new WeakMap<Database.Database, ActiveTransaction>();

export function isInTransaction(sqlite: Database.Database): boolean {
  return active.has(sqlite);
}

/**
 * Runs fn inside one transaction. Nested calls join the outer transaction.
 * Must be synchronous: the SQLite connection is shared, and a transaction that
 * spans an await would leak into the next request.
 */
export function withTx<T>(sqlite: Database.Database, fn: (tx: Tx) => T): T {
  const current = active.get(sqlite);

  if (current) {
    const nested: Tx = { id: current.id, depth: current.depth + 1, sqlite };
    current.depth += 1;
    try {
      const result = fn(nested);
      assertSynchronous(result);
      return result;
    } finally {
      current.depth -= 1;
    }
  }

  const state: ActiveTransaction = { id: randomUUID(), depth: 0 };
  sqlite.exec('BEGIN IMMEDIATE');
  active.set(sqlite, state);
  try {
    const result = fn({ id: state.id, depth: 0, sqlite });
    assertSynchronous(result);
    sqlite.exec('COMMIT');
    return result;
  } catch (error) {
    if (sqlite.inTransaction) sqlite.exec('ROLLBACK');
    throw error;
  } finally {
    active.delete(sqlite);
  }
}

function assertSynchronous(value: unknown): void {
  if (value instanceof Promise) {
    throw new Error('withTx must be synchronous; do not await inside a transaction');
  }
}
