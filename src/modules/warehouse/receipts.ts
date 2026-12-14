import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Role } from '../../core/auth/permissions';
import { createProductInTx, findProductBySku, type CreateProductInput } from '../../core/catalog/catalog';
import type { PartyRow, ProductRow } from '../../core/db/schema/core';
import { withTx } from '../../core/db/tx';
import {
  createOutboxNotificationPort,
  recordMasterDataChange,
  type MasterDataAction,
} from '../../core/notifications/staff-master-data-alert';
import { createPartyInTx } from '../../core/parties/parties';
import { bindSupplierPrefix } from '../../core/parties/prefixes';
import type { NotificationPort } from '../../core/ports/notification';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { postMovement } from './ledger';
import { DEFAULT_LOCATION_ID, findLocation } from './locations';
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

export interface AtomicNewSupplierInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
}

export interface AtomicBindPrefixInput {
  prefix: string;
  partyId?: string;
  newSupplier?: AtomicNewSupplierInput;
}

export interface AtomicReceiptLineInput {
  productId?: string;
  sku?: string;
  newProduct?: CreateProductInput;
  qty?: number;
  packs?: number;
  unitsPerPack?: number;
  looseUnits?: number;
  costPerUnit?: number;
  unitCost?: number;
}

export interface CreateAtomicReceiptInput {
  actor: { id: string; role: Role; name?: string };
  supplierPartyId?: string;
  locationId?: string;
  reference: string;
  note?: string | null;
  idempotencyKey: string;
  bindPrefix?: AtomicBindPrefixInput;
  newProducts?: CreateProductInput[];
  lines: AtomicReceiptLineInput[];
  notifications?: NotificationPort;
}

export interface CreateAtomicReceiptResult {
  receiptId: string;
  supplierPartyId: string;
  movements: number;
  createdProducts: string[];
  boundPrefix: string | null;
}

class ReceiptTxAbort extends Error {
  constructor(public readonly failure: PortResult<never>) {
    super(failure.ok ? '' : failure.message);
  }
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

export function createAtomicReceipt(
  sqlite: Database.Database,
  input: CreateAtomicReceiptInput,
  now = new Date(),
): PortResult<CreateAtomicReceiptResult> {
  const reference = input.reference.trim();
  if (reference === '') return fail('conflict', 'reference is required');
  if (input.lines.length === 0) return fail('conflict', 'receipt needs at least one line');
  const locationId = input.locationId?.trim() || DEFAULT_LOCATION_ID;
  if (!findLocation(sqlite, locationId)) return fail('conflict', `unknown location: ${locationId}`);

  const existing = sqlite.prepare('SELECT id FROM wh_stock_receipts WHERE idempotency_key = ?').get(input.idempotencyKey) as
    | { id: string }
    | undefined;
  if (existing) return fail('conflict', 'this receipt was already posted');

  const notifications = input.notifications ?? createOutboxNotificationPort(sqlite, () => now);
  const receiptId = randomUUID();
  const ts = now.toISOString();

  try {
    const result = withTx(sqlite, (tx) => {
      const actions: MasterDataAction[] = [];
      let resolvedSupplierId = input.supplierPartyId?.trim() || '';
      let boundPrefix: string | null = null;

      if (input.bindPrefix) {
        if (input.bindPrefix.newSupplier) {
          const created = createPartyInTx(
            tx,
            { ...input.bindPrefix.newSupplier, type: 'supplier' },
            now,
          );
          if (resolvedSupplierId && resolvedSupplierId !== created.party.id) {
            throw new ReceiptTxAbort(fail('conflict', 'supplierPartyId conflicts with bindPrefix.newSupplier'));
          }
          resolvedSupplierId = created.party.id;
          actions.push({
            action: 'supplier_created',
            entityType: 'party',
            entityId: created.party.id,
            moduleId: 'warehouse',
            summary: `Pemasok baru: ${created.party.name}`,
          });
        } else if (input.bindPrefix.partyId) {
          if (resolvedSupplierId && resolvedSupplierId !== input.bindPrefix.partyId) {
            throw new ReceiptTxAbort(fail('conflict', 'supplierPartyId conflicts with bindPrefix.partyId'));
          }
          resolvedSupplierId = input.bindPrefix.partyId;
        }

        if (!resolvedSupplierId) {
          throw new ReceiptTxAbort(fail('conflict', 'supplierPartyId or bindPrefix.newSupplier is required'));
        }

        const bound = bindSupplierPrefix(
          tx,
          {
            prefix: input.bindPrefix.prefix,
            partyId: resolvedSupplierId,
            createdBy: input.actor.id,
          },
          now,
        );
        boundPrefix = bound.prefix;
        actions.push({
          action: 'prefix_bound',
          entityType: 'supplier_prefix',
          entityId: bound.prefix,
          moduleId: 'warehouse',
          summary: `Prefix ${bound.prefix} -> ${resolvedSupplierId}`,
        });
      }

      if (!resolvedSupplierId) {
        throw new ReceiptTxAbort(fail('conflict', 'supplierPartyId is required'));
      }
      const supplier = supplierOf(tx.sqlite, resolvedSupplierId);
      if (!supplier) {
        throw new ReceiptTxAbort(fail('conflict', `supplier not found or not a supplier: ${resolvedSupplierId}`));
      }

      const duplicate = tx.sqlite
        .prepare('SELECT id FROM wh_stock_receipts WHERE supplier_party_id = ? AND reference = ?')
        .get(resolvedSupplierId, reference) as { id: string } | undefined;
      if (duplicate) {
        throw new ReceiptTxAbort(fail('conflict', `reference already used for this supplier: ${reference}`));
      }

      const createdProducts: string[] = [];
      for (const np of input.newProducts ?? []) {
        const created = createProductInTx(tx, np, now);
        createdProducts.push(created.id);
        actions.push({
          action: 'product_created',
          entityType: 'product',
          entityId: created.id,
          moduleId: 'warehouse',
          summary: `Produk baru: ${created.sku} (${created.name})`,
        });
      }

      tx.sqlite
        .prepare(
          `INSERT INTO wh_stock_receipts (id, supplier_party_id, reference, received_by, received_at, note, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(receiptId, resolvedSupplierId, reference, input.actor.id, ts, input.note ?? null, input.idempotencyKey);

      const seenProducts = new Set<string>();
      for (const line of input.lines) {
        let product: ProductRow | null = null;
        if (line.newProduct) {
          product = createProductInTx(tx, line.newProduct, now);
          createdProducts.push(product.id);
          actions.push({
            action: 'product_created',
            entityType: 'product',
            entityId: product.id,
            moduleId: 'warehouse',
            summary: `Produk baru: ${product.sku} (${product.name})`,
          });
        } else if (line.productId) {
          product =
            (tx.sqlite.prepare('SELECT * FROM core_products WHERE id = ?').get(line.productId) as ProductRow | undefined) ??
            null;
          if (!product) {
            throw new ReceiptTxAbort(fail('conflict', `product not found: ${line.productId}`));
          }
        } else if (line.sku) {
          product = findProductBySku(tx.sqlite, line.sku);
          if (!product) {
            throw new ReceiptTxAbort(fail('conflict', `product sku not found: ${line.sku}`));
          }
        } else {
          throw new ReceiptTxAbort(fail('conflict', 'line requires productId, sku, or newProduct'));
        }

        if (seenProducts.has(product.id)) {
          throw new ReceiptTxAbort(fail('conflict', `duplicate product line: ${product.id}`));
        }
        seenProducts.add(product.id);

        const packs = line.packs ?? 0;
        const looseUnits = line.looseUnits ?? 0;
        const unitsPerPack = line.unitsPerPack ?? product.units_per_pack ?? 1;
        if (!Number.isInteger(packs) || packs < 0) {
          throw new ReceiptTxAbort(fail('conflict', 'packs must be a non-negative integer'));
        }
        if (!Number.isInteger(looseUnits) || looseUnits < 0) {
          throw new ReceiptTxAbort(fail('conflict', 'looseUnits must be a non-negative integer'));
        }
        if (!Number.isInteger(unitsPerPack) || unitsPerPack < 1) {
          throw new ReceiptTxAbort(fail('conflict', 'unitsPerPack must be a positive integer'));
        }

        const qty = line.qty !== undefined ? line.qty : packs * unitsPerPack + looseUnits;
        if (!Number.isInteger(qty) || qty <= 0) {
          throw new ReceiptTxAbort(fail('conflict', 'line quantity must be a positive integer'));
        }

        const unitCost = line.costPerUnit ?? line.unitCost ?? 0;
        if (!Number.isInteger(unitCost) || unitCost < 0) {
          throw new ReceiptTxAbort(fail('conflict', 'line unit cost must be a non-negative integer'));
        }

        tx.sqlite
          .prepare('INSERT INTO wh_stock_receipt_lines (id, receipt_id, product_id, qty, unit_cost) VALUES (?, ?, ?, ?, ?)')
          .run(randomUUID(), receiptId, product.id, qty, unitCost);

        const movement = postMovement(
          tx,
          {
            productId: product.id,
            locationId,
            delta: qty,
            reason: 'supplier_receipt',
            sourceType: 'warehouse_receipt',
            sourceId: receiptId,
            idempotencyKey: `receipt:${receiptId}:${product.id}`,
            actorUserId: input.actor.id,
            note: reference,
          },
          now,
        );
        if (!movement.ok) {
          throw new ReceiptTxAbort(movement);
        }
      }

      recordMasterDataChange(
        sqlite,
        notifications,
        tx,
        { actor: input.actor, actions },
        now,
      );

      return ok<CreateAtomicReceiptResult>({
        receiptId,
        supplierPartyId: resolvedSupplierId,
        movements: input.lines.length,
        createdProducts,
        boundPrefix,
      });
    });

    return result;
  } catch (error) {
    if (error instanceof ReceiptTxAbort) return error.failure;
    return fail('conflict', error instanceof Error ? error.message : 'atomic receipt failed');
  }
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
