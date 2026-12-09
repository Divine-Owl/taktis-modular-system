import type Database from 'better-sqlite3';
import { hasAddon } from '../../core/license/license';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { Tx } from '../../core/ports/tx';
import { getBatch } from './batches';

export const COSTING_ADDON = 'PR-06';

export interface BatchCostLine {
  componentProductId: string;
  qty: number;
  hppIdr: number;
  costIdr: number;
}

export interface BatchCost {
  batchId: string;
  costIdr: number;
  costedAt: string;
  lines: BatchCostLine[];
}

/** The add-on migration may not have run, so the column is discovered at runtime. */
export function costColumnPresent(sqlite: Database.Database): boolean {
  const columns = sqlite.prepare('PRAGMA table_info(prod_batches)').all() as Array<{ name: string }>;
  return columns.some((column) => column.name === 'cost_idr');
}

function lineRows(sqlite: Database.Database, batchId: string): BatchCostLine[] {
  const rows = sqlite
    .prepare(
      `SELECT m.component_product_id AS component_product_id,
              COALESCE(m.consumed_qty, 0) AS qty,
              COALESCE(p.hpp_idr, 0) AS hpp
       FROM prod_batch_materials m
       LEFT JOIN core_products p ON p.id = m.component_product_id
       WHERE m.batch_id = ?
       ORDER BY m.component_product_id`,
    )
    .all(batchId) as Array<{ component_product_id: string; qty: number; hpp: number }>;
  return rows.map((row) => ({
    componentProductId: row.component_product_id,
    qty: row.qty,
    hppIdr: row.hpp,
    costIdr: row.qty * row.hpp,
  }));
}

/**
 * PR-06: the batch cost is consumed quantity times the component HPP at the
 * moment of completion. It is written once, in the completion transaction, and
 * never recalculated, so a later HPP edit leaves the stored number alone.
 */
export function applyBatchCost(tx: Tx, batchId: string, now = new Date()): number | null {
  if (!hasAddon(COSTING_ADDON) || !costColumnPresent(tx.sqlite)) return null;
  const batch = getBatch(tx.sqlite, batchId);
  if (!batch) return null;
  if (batch.cost_idr !== undefined && batch.cost_idr !== null) return batch.cost_idr;

  const lines = lineRows(tx.sqlite, batchId);
  const costIdr = lines.reduce((sum, line) => sum + line.costIdr, 0);
  if (!Number.isSafeInteger(costIdr) || costIdr < 0) {
    throw new Error('batch cost overflowed a safe integer');
  }

  tx.sqlite
    .prepare('UPDATE prod_batches SET cost_idr = ?, costed_at = ? WHERE id = ? AND cost_idr IS NULL')
    .run(costIdr, now.toISOString(), batchId);
  return costIdr;
}

/**
 * Reads the stored cost. It is a read of history, never a recalculation: the
 * lines are returned for display only, and the stored total is authoritative.
 */
export function batchCost(sqlite: Database.Database, batchId: string): PortResult<BatchCost | null> {
  if (!hasAddon(COSTING_ADDON)) return fail('unavailable', 'batch costing add-on is not licensed');
  if (!costColumnPresent(sqlite)) return fail('unavailable', 'batch costing migration has not run');
  const batch = getBatch(sqlite, batchId);
  if (!batch) return fail('conflict', 'batch not found');
  if (batch.cost_idr === undefined || batch.cost_idr === null || batch.costed_at === null || batch.costed_at === undefined) {
    return ok(null);
  }
  return ok({
    batchId: batch.id,
    costIdr: batch.cost_idr,
    costedAt: batch.costed_at,
    lines: lineRows(sqlite, batchId),
  });
}
