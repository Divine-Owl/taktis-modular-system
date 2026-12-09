import type Database from 'better-sqlite3';
import { getBatch } from './batches';
import { STAGES } from './stages';
import type { BatchRow, Stage } from './schema';

export interface BatchYield {
  batchId: string;
  code: string;
  targetQty: number;
  actualQty: number | null;
  variance: number | null;
  yieldBp: number | null;
  completed: boolean;
}

export interface BoardBatch {
  id: string;
  code: string;
  productId: string;
  productName: string;
  targetQty: number;
  actualQty: number | null;
  dueDate: string | null;
  assigneeName: string | null;
  overdue: boolean;
}

export interface BoardColumn {
  stage: Stage;
  batches: BoardBatch[];
}

const ACTIVE: Stage[] = ['queued', 'in_progress', 'qc'];

export function isOverdue(batch: Pick<BatchRow, 'stage' | 'due_date'>, now = new Date()): boolean {
  if (!ACTIVE.includes(batch.stage) || !batch.due_date) return false;
  return batch.due_date < now.toISOString().slice(0, 10);
}

/**
 * PR-08: variance is actual minus target. It is derived on read; no column
 * stores it, and completion records one actual quantity with no scrap ledger.
 */
export function batchYield(sqlite: Database.Database, batchId: string): BatchYield | null {
  const batch = getBatch(sqlite, batchId);
  if (!batch) return null;
  const actual = batch.actual_qty;
  return {
    batchId: batch.id,
    code: batch.code,
    targetQty: batch.target_qty,
    actualQty: actual,
    variance: actual === null ? null : actual - batch.target_qty,
    yieldBp: actual === null || batch.target_qty === 0 ? null : Math.round((actual / batch.target_qty) * 10000),
    completed: batch.stage === 'completed',
  };
}

/** PR-07: one list per stage, ordered by due date, with the overdue flag. No drag board. */
export function stageBoard(sqlite: Database.Database, now = new Date()): BoardColumn[] {
  const rows = sqlite
    .prepare(
      `SELECT b.*, p.name AS product_name, u.name AS assignee_name
       FROM prod_batches b
       JOIN core_products p ON p.id = b.product_id
       LEFT JOIN core_users u ON u.id = b.assignee_user_id
       ORDER BY b.due_date IS NULL, b.due_date, b.code`,
    )
    .all() as Array<BatchRow & { product_name: string; assignee_name: string | null }>;

  return STAGES.map((stage) => ({
    stage,
    batches: rows
      .filter((row) => row.stage === stage)
      .map((row) => ({
        id: row.id,
        code: row.code,
        productId: row.product_id,
        productName: row.product_name,
        targetQty: row.target_qty,
        actualQty: row.actual_qty,
        dueDate: row.due_date,
        assigneeName: row.assignee_name,
        overdue: isOverdue(row, now),
      })),
  }));
}

export function activeBatchCount(sqlite: Database.Database): number {
  return (
    sqlite.prepare("SELECT COUNT(*) AS n FROM prod_batches WHERE stage IN ('queued', 'in_progress', 'qc')").get() as {
      n: number;
    }
  ).n;
}

export function overdueBatchCount(sqlite: Database.Database, now = new Date()): number {
  return (
    sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM prod_batches
         WHERE stage IN ('queued', 'in_progress', 'qc') AND due_date IS NOT NULL AND due_date < ?`,
      )
      .get(now.toISOString().slice(0, 10)) as { n: number }
  ).n;
}
