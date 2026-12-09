import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { PartyRow } from '../../core/db/schema/core';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { postMovement } from './ledger';
import { findLocation } from './locations';
import type { ReceiptLineRow, ReceiptRow } from './schema';

export interface ReceiptLineInput {
  productId: string;
  qty: number;
  unitCost: number;
}

export interface CreateReceiptInput {
  supplierPartyId: string;
  locationId: string;
  reference: string;
  receivedBy: string;
  note?: string | null;
  lines: ReceiptLineInput[];
  idempotencyKey: string;
}

export interface CreateReceiptResult {
  receiptId: string;
  movements: number;
}

function supplierOf(sqlite: Database.Database, partyId: string): PartyRow | null {
  const row = sqlite.prepare('SELECT * FROM core_parties WHERE id = ?').get(partyId) as PartyRow | undefined;
  if (!row) return null;
  if (row.merged_into_id !== null) return null;
  if (row.type !== 'supplier' && row.type !== 'both') return null;
  return row;
}

/**
 * WH-09: one receipt header, one line per product, one inbound movement per
 * line. The supplier is a Core party of type supplier or both. No purchase
 * order state machine exists; a receipt is a single commit.
 */
export function createReceipt(
  sqlite: Database.Database,
  input: CreateReceiptInput,
  now = new Date(),
): PortResult<CreateReceiptResult> {
  const reference = input.reference.trim();
  if (reference === '') return fail('conflict', 'reference is required');
  if (input.lines.length === 0) return fail('conflict', 'receipt needs at least one line');

  const supplier = supplierOf(sqlite, input.supplierPartyId);
  if (!supplier) return fail('conflict', `supplier not found or not a supplier: ${input.supplierPartyId}`);
  if (!findLocation(sqlite, input.locationId)) return fail('conflict', `unknown location: ${input.locationId}`);

  const seen = new Set<string>();
  for (const line of input.lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) return fail('conflict', 'line quantity must be a positive integer');
    if (!Number.isInteger(line.unitCost) || line.unitCost < 0) return fail('conflict', 'line unit cost must be a non-negative integer');
    if (seen.has(line.productId)) return fail('conflict', `duplicate product line: ${line.productId}`);
    seen.add(line.productId);
  }

  const existing = sqlite.prepare('SELECT id FROM wh_stock_receipts WHERE idempotency_key = ?').get(input.idempotencyKey) as
    | { id: string }
    | undefined;
  if (existing) return fail('conflict', 'this receipt was already posted');

  const duplicate = sqlite
    .prepare('SELECT id FROM wh_stock_receipts WHERE supplier_party_id = ? AND reference = ?')
    .get(input.supplierPartyId, reference) as { id: string } | undefined;
  if (duplicate) return fail('conflict', `reference already used for this supplier: ${reference}`);

  const receiptId = randomUUID();
  const ts = now.toISOString();

  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO wh_stock_receipts (id, supplier_party_id, reference, received_by, received_at, note, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(receiptId, input.supplierPartyId, reference, input.receivedBy, ts, input.note ?? null, input.idempotencyKey);

    for (const line of input.lines) {
      tx.sqlite
        .prepare('INSERT INTO wh_stock_receipt_lines (id, receipt_id, product_id, qty, unit_cost) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), receiptId, line.productId, line.qty, line.unitCost);

      const movement = postMovement(
        tx,
        {
          productId: line.productId,
          locationId: input.locationId,
          delta: line.qty,
          reason: 'supplier_receipt',
          sourceType: 'warehouse_receipt',
          sourceId: receiptId,
          idempotencyKey: `receipt:${receiptId}:${line.productId}`,
          actorUserId: input.receivedBy,
          note: reference,
        },
        now,
      );
      if (!movement.ok) return fail(movement.reason, movement.message);
    }

    return ok({ receiptId, movements: input.lines.length });
  });
}

export function getReceipt(sqlite: Database.Database, receiptId: string): ReceiptRow | null {
  return (sqlite.prepare('SELECT * FROM wh_stock_receipts WHERE id = ?').get(receiptId) as ReceiptRow | undefined) ?? null;
}

export function listReceiptLines(sqlite: Database.Database, receiptId: string): ReceiptLineRow[] {
  return sqlite.prepare('SELECT * FROM wh_stock_receipt_lines WHERE receipt_id = ? ORDER BY product_id').all(receiptId) as ReceiptLineRow[];
}

export interface SupplierHistoryRow extends ReceiptRow {
  line_count: number;
  total_qty: number;
}

export function supplierHistory(sqlite: Database.Database, supplierPartyId: string, limit = 50): SupplierHistoryRow[] {
  return sqlite
    .prepare(
      `SELECT r.*, COUNT(l.id) AS line_count, COALESCE(SUM(l.qty), 0) AS total_qty
       FROM wh_stock_receipts r
       LEFT JOIN wh_stock_receipt_lines l ON l.receipt_id = r.id
       WHERE r.supplier_party_id = ?
       GROUP BY r.id
       ORDER BY r.received_at DESC, r.id
       LIMIT ?`,
    )
    .all(supplierPartyId, limit) as SupplierHistoryRow[];
}
