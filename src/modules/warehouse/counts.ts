import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { parseCsv, type CsvError } from '../../core/csv/csv';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { findProductBySku } from '../../core/catalog/catalog';
import { getLevel, postMovement } from './ledger';
import type { CountLineRow, CountRow } from './schema';

export const COUNT_CSV_HEADER = ['sku', 'counted_qty'];

export interface CountLineInput {
  productId: string;
  expectedQty: number;
  countedQty: number;
  variance: number;
}

export interface CreateCountResult {
  countId: string;
  lines: CountLineInput[];
}

function numberCell(text: string): number | null {
  if (!/^-?\d+$/.test(text.trim())) return null;
  return Number(text.trim());
}

/** WH-04: parse counted quantities, compute variance, and store a draft. */
export function createCount(
  sqlite: Database.Database,
  input: { locationId: string; csv: string; startedBy: string },
  now = new Date(),
): PortResult<CreateCountResult> {
  const sha256 = createHash('sha256').update(input.csv, 'utf8').digest('hex');
  const clash = sqlite.prepare('SELECT id FROM wh_counts WHERE file_sha256 = ?').get(sha256) as { id: string } | undefined;
  if (clash) return fail('conflict', 'this count file was already imported');

  const parsed = parseCsv(input.csv);
  const errors: CsvError[] = [...parsed.errors];
  const header = parsed.header.map((name) => name.trim().toLowerCase());
  const skuAt = header.indexOf('sku');
  const qtyAt = header.indexOf('counted_qty') === -1 ? header.indexOf('qty') : header.indexOf('counted_qty');
  if (skuAt === -1 || qtyAt === -1) return fail('conflict', 'header must contain sku and counted_qty');

  const lines: CountLineInput[] = [];
  parsed.rows.forEach((cells, offset) => {
    const line = offset + 2;
    const sku = (cells[skuAt] ?? '').trim();
    const counted = numberCell(cells[qtyAt] ?? '');
    if (sku === '') {
      errors.push({ row: line, message: 'sku is empty' });
      return;
    }
    if (counted === null || counted < 0) {
      errors.push({ row: line, message: `counted_qty must be a non-negative integer` });
      return;
    }
    const product = findProductBySku(sqlite, sku);
    if (!product) {
      errors.push({ row: line, message: `unknown sku: ${sku}` });
      return;
    }
    const expected = getLevel(sqlite, input.locationId, product.id)?.on_hand ?? 0;
    lines.push({ productId: product.id, expectedQty: expected, countedQty: counted, variance: counted - expected });
  });

  if (errors.length > 0) return fail('conflict', errors.map((error) => `row ${error.row}: ${error.message}`).join('; '));

  const id = randomUUID();
  const ts = now.toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        'INSERT INTO wh_counts (id, location_id, status, file_sha256, started_by, created_at, posted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      )
      .run(id, input.locationId, 'draft', sha256, input.startedBy, ts);
    for (const line of lines) {
      tx.sqlite
        .prepare(
          'INSERT INTO wh_count_lines (id, count_id, product_id, expected_qty, counted_qty, variance, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(randomUUID(), id, line.productId, line.expectedQty, line.countedQty, line.variance, null);
    }
  });

  return ok({ countId: id, lines });
}

export function getCount(sqlite: Database.Database, countId: string): CountRow | null {
  return (sqlite.prepare('SELECT * FROM wh_counts WHERE id = ?').get(countId) as CountRow | undefined) ?? null;
}

export function listCountLines(sqlite: Database.Database, countId: string): CountLineRow[] {
  return sqlite.prepare('SELECT * FROM wh_count_lines WHERE count_id = ? ORDER BY product_id').all(countId) as CountLineRow[];
}

/** Posts one movement per non-zero variance and marks the count posted. */
export function postCount(
  sqlite: Database.Database,
  input: { countId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ posted: number }> {
  const count = getCount(sqlite, input.countId);
  if (!count) return fail('conflict', 'count not found');
  if (count.status === 'posted') return fail('conflict', 'count already posted');

  return withTx(sqlite, (tx) => {
    let posted = 0;
    for (const line of listCountLines(tx.sqlite, input.countId)) {
      if (line.variance === 0) continue;
      const movement = postMovement(
        tx,
        {
          productId: line.product_id,
          locationId: count.location_id,
          delta: line.variance,
          reason: 'stock_count',
          sourceType: 'stock_count',
          sourceId: input.countId,
          idempotencyKey: `count:${input.countId}:${line.product_id}`,
          actorUserId: input.actorUserId,
        },
        now,
      );
      if (!movement.ok) return fail('conflict', movement.message ?? 'count post failed');
      posted += 1;
    }
    tx.sqlite.prepare("UPDATE wh_counts SET status = 'posted', posted_at = ? WHERE id = ?").run(now.toISOString(), input.countId);
    return ok({ posted });
  });
}
