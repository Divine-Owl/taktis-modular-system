import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ProductRow } from '../../core/db/schema/core';
import { findProductBySku } from '../../core/catalog/catalog';
import { parseCsv, type CsvError } from '../../core/csv/csv';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { postMovement } from './ledger';
import { defaultLocation, listLocations } from './locations';

export const OPENING_CSV_HEADER = ['sku', 'quantity', 'location', 'note'];

export interface OpeningImportResult {
  importId: string;
  imported: number;
  skipped: CsvError[];
}

function quantityCell(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * WH-08: opening stock by SKU. An unknown SKU or a bad quantity is reported per
 * row and skipped; every valid row commits. The file SHA-256 makes the import
 * run at most once.
 */
export function importOpeningStock(
  sqlite: Database.Database,
  input: { csv: string; importedBy: string },
  now = new Date(),
): PortResult<OpeningImportResult> {
  const sha256 = createHash('sha256').update(input.csv, 'utf8').digest('hex');
  const clash = sqlite.prepare('SELECT id FROM wh_opening_imports WHERE file_sha256 = ?').get(sha256) as
    | { id: string }
    | undefined;
  if (clash) return fail('conflict', 'this opening stock file was already imported');

  const parsed = parseCsv(input.csv);
  const errors: CsvError[] = [...parsed.errors];
  const header = parsed.header.map((name) => name.trim().toLowerCase());
  const skuAt = header.indexOf('sku');
  const qtyAt = header.indexOf('quantity');
  const locationAt = header.indexOf('location');
  const noteAt = header.indexOf('note');
  if (skuAt === -1 || qtyAt === -1) return fail('conflict', 'header must contain sku and quantity');

  const fallback = defaultLocation(sqlite);
  const locations = new Map(listLocations(sqlite, false).map((row) => [row.name.trim().toLowerCase(), row]));

  interface Line {
    row: number;
    product: ProductRow;
    locationId: string;
    quantity: number;
    note: string | null;
  }
  const lines: Line[] = [];

  parsed.rows.forEach((cells, offset) => {
    const row = offset + 2;
    const sku = (cells[skuAt] ?? '').trim();
    const quantity = quantityCell(cells[qtyAt] ?? '');
    if (sku === '') {
      errors.push({ row, message: 'sku is empty' });
      return;
    }
    const product = findProductBySku(sqlite, sku);
    if (!product) {
      errors.push({ row, message: `unknown sku: ${sku}` });
      return;
    }
    if (quantity === null) {
      errors.push({ row, message: 'quantity must be a positive integer' });
      return;
    }
    const locationName = locationAt === -1 ? '' : (cells[locationAt] ?? '').trim();
    const location = locationName === '' ? fallback : locations.get(locationName.toLowerCase());
    if (!location) {
      errors.push({ row, message: `unknown location: ${locationName}` });
      return;
    }
    const note = noteAt === -1 ? '' : (cells[noteAt] ?? '').trim();
    lines.push({ row, product, locationId: location.id, quantity, note: note === '' ? null : note });
  });

  if (lines.length === 0) {
    return fail('conflict', errors.map((error) => `row ${error.row}: ${error.message}`).join('; ') || 'nothing to import');
  }

  const importId = randomUUID();
  const ts = now.toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO wh_opening_imports (id, file_sha256, imported_by, imported_rows, skipped_rows, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(importId, sha256, input.importedBy, lines.length, errors.length, ts);

    for (const line of lines) {
      const movement = postMovement(
        tx,
        {
          productId: line.product.id,
          locationId: line.locationId,
          delta: line.quantity,
          reason: 'opening',
          sourceType: 'opening_import',
          sourceId: importId,
          idempotencyKey: `opening:${importId}:${line.row}`,
          actorUserId: input.importedBy,
          note: line.note,
        },
        now,
      );
      if (!movement.ok) throw new Error(movement.message ?? 'opening movement failed');
    }
  });

  return ok({ importId, imported: lines.length, skipped: errors });
}

export interface OpeningImportRow {
  id: string;
  file_sha256: string;
  imported_by: string;
  imported_rows: number;
  skipped_rows: number;
  created_at: string;
}

export function listOpeningImports(sqlite: Database.Database, limit = 20): OpeningImportRow[] {
  return sqlite
    .prepare('SELECT * FROM wh_opening_imports ORDER BY created_at DESC, id LIMIT ?')
    .all(limit) as OpeningImportRow[];
}

/** WH-11: an exact barcode resolves one product, otherwise null. */
export function scanBarcode(sqlite: Database.Database, barcode: string): ProductRow | null {
  const code = barcode.trim();
  if (code === '') return null;
  return (sqlite.prepare('SELECT * FROM core_products WHERE barcode = ? AND active = 1').get(code) as ProductRow | undefined) ?? null;
}

