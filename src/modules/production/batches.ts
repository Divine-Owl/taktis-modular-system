import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { nextDocumentNumber } from '../../core/numbering/numbering';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { activeBom, bomLines, plannedQty } from './bom';
import type { BatchMaterialRow, BatchRow } from './schema';

export interface CreateBatchInput {
  productId: string;
  targetQty: number;
  dueDate?: string | null;
  assigneeUserId?: string | null;
  note?: string | null;
  actorUserId: string;
  code?: string;
}

export function getBatch(sqlite: Database.Database, batchId: string): BatchRow | null {
  return (sqlite.prepare('SELECT * FROM prod_batches WHERE id = ?').get(batchId) as BatchRow | undefined) ?? null;
}

export function batchByCode(sqlite: Database.Database, code: string): BatchRow | null {
  return (sqlite.prepare('SELECT * FROM prod_batches WHERE code = ?').get(code) as BatchRow | undefined) ?? null;
}

export function batchMaterials(sqlite: Database.Database, batchId: string): BatchMaterialRow[] {
  return sqlite
    .prepare('SELECT * FROM prod_batch_materials WHERE batch_id = ? ORDER BY component_product_id')
    .all(batchId) as BatchMaterialRow[];
}

export function listBatches(sqlite: Database.Database, limit = 200): BatchRow[] {
  return sqlite.prepare('SELECT * FROM prod_batches ORDER BY created_at DESC, code DESC LIMIT ?').all(limit) as BatchRow[];
}

/**
 * PR-01: a batch is created from the product's active BOM. Planned materials are
 * copied onto the batch as rows, so a later BOM edit cannot change an open batch.
 */
export function createBatch(
  sqlite: Database.Database,
  input: CreateBatchInput,
  now = new Date(),
): PortResult<{ batch: BatchRow; materials: BatchMaterialRow[] }> {
  if (!Number.isFinite(input.targetQty) || input.targetQty <= 0) {
    return fail('conflict', 'target qty must be positive');
  }
  const product = sqlite.prepare('SELECT id, active FROM core_products WHERE id = ?').get(input.productId) as
    | { id: string; active: number }
    | undefined;
  if (!product) return fail('conflict', `unknown product: ${input.productId}`);
  if (product.active !== 1) return fail('conflict', 'product is inactive');

  const bom = activeBom(sqlite, input.productId);
  if (!bom) return fail('conflict', 'product has no active BOM');
  const lines = bomLines(sqlite, bom.id);
  if (lines.length === 0) return fail('conflict', 'the active BOM has no components');

  if (input.code !== undefined && input.code.trim() === '') return fail('conflict', 'batch code cannot be blank');
  const requestedCode = input.code?.trim();

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    let code = requestedCode;
    if (code) {
      if (batchByCode(tx.sqlite, code)) return fail('conflict', `batch code already used: ${code}`);
    } else {
      const allocated = nextDocumentNumber(tx, { documentType: 'production_batch', prefix: 'B-' });
      if (!allocated.ok) return allocated as PortResult<never>;
      code = allocated.data.value;
    }

    const batchId = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO prod_batches
          (id, code, product_id, bom_id, target_qty, stage, assignee_user_id, due_date, note, created_by,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        batchId,
        code,
        input.productId,
        bom.id,
        input.targetQty,
        input.assigneeUserId ?? null,
        input.dueDate ?? null,
        input.note ?? null,
        input.actorUserId,
        ts,
        ts,
      );

    for (const line of lines) {
      tx.sqlite
        .prepare(
          `INSERT INTO prod_batch_materials (id, batch_id, component_product_id, planned_qty, reserved_qty, consumed_qty)
           VALUES (?, ?, ?, ?, 0, 0)`,
        )
        .run(randomUUID(), batchId, line.component_product_id, plannedQty(line.qty, input.targetQty, line.scrap_bp));
    }

    appendAudit(
      tx,
      {
        moduleId: 'production',
        actorUserId: input.actorUserId,
        action: 'production.batch.created',
        entityType: 'batch',
        entityId: batchId,
        metadata: { code, productId: input.productId, targetQty: input.targetQty },
      },
      now,
    );

    const batch = getBatch(tx.sqlite, batchId);
    if (!batch) return fail('conflict', 'batch was not stored');
    return ok({ batch, materials: batchMaterials(tx.sqlite, batchId) });
  });
}
