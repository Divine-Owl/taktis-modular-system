import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ProductRow } from '../db/schema/core';
import { withTx } from '../db/tx';
import type { Tx } from '../ports/tx';

export interface CreateProductInput {
  sku: string;
  name: string;
  unit?: string;
  category?: string | null;
  hppIdr?: number;
  priceIdr?: number;
  barcode?: string | null;
  minQty?: number;
  packLabel?: string | null;
  unitsPerPack?: number;
}

export function createProductInTx(tx: Tx, input: CreateProductInput, now = new Date()): ProductRow {
  const id = randomUUID();
  const ts = now.toISOString();
  const sku = input.sku.trim();
  const name = input.name.trim();
  if (sku === '') throw new Error('sku is required');
  if (name === '') throw new Error('name is required');
  const hpp = input.hppIdr ?? 0;
  const price = input.priceIdr ?? 0;
  const minQty = input.minQty ?? 0;
  const unitsPerPack = input.unitsPerPack ?? 1;
  const packLabel = input.packLabel?.trim() || null;
  if (!Number.isInteger(hpp) || hpp < 0) throw new Error('hppIdr must be a non-negative integer');
  if (!Number.isInteger(price) || price < 0) throw new Error('priceIdr must be a non-negative integer');
  if (!Number.isInteger(minQty) || minQty < 0) throw new Error('minQty must be a non-negative integer');
  if (!Number.isInteger(unitsPerPack) || unitsPerPack < 1) throw new Error('unitsPerPack must be a positive integer');

  tx.sqlite
    .prepare(
      `INSERT INTO core_products (id, sku, name, unit, category, hpp_idr, price_idr, barcode, min_qty, pack_label, units_per_pack, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      id,
      sku,
      name,
      input.unit ?? 'pcs',
      input.category ?? null,
      hpp,
      price,
      input.barcode ?? null,
      minQty,
      packLabel,
      unitsPerPack,
      ts,
      ts,
    );

  return tx.sqlite.prepare('SELECT * FROM core_products WHERE id = ?').get(id) as ProductRow;
}

export function createProduct(sqlite: Database.Database, input: CreateProductInput, now = new Date()): ProductRow {
  return withTx(sqlite, (tx) => createProductInTx(tx, input, now));
}

export function findProductBySku(sqlite: Database.Database, sku: string): ProductRow | null {
  return (
    (sqlite.prepare('SELECT * FROM core_products WHERE sku = ? COLLATE NOCASE').get(sku.trim()) as ProductRow | undefined) ??
    null
  );
}

export function findProductById(sqlite: Database.Database, productId: string): ProductRow | null {
  return (sqlite.prepare('SELECT * FROM core_products WHERE id = ?').get(productId) as ProductRow | undefined) ?? null;
}

export function listProducts(sqlite: Database.Database, limit = 100): ProductRow[] {
  return sqlite.prepare('SELECT * FROM core_products ORDER BY name LIMIT ?').all(limit) as ProductRow[];
}
