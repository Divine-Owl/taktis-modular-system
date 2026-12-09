import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { BomLineRow, BomRow } from './schema';

export interface BomLineInput {
  componentProductId: string;
  qty: number;
  scrapBp?: number;
  unit?: string;
}

export interface SaveBomInput {
  productId: string;
  lines: BomLineInput[];
  yieldNote?: string | null;
}

export function activeBom(sqlite: Database.Database, productId: string): BomRow | null {
  return (
    (sqlite.prepare('SELECT * FROM prod_boms WHERE product_id = ? AND active = 1').get(productId) as BomRow | undefined) ??
    null
  );
}

export function bomById(sqlite: Database.Database, bomId: string): BomRow | null {
  return (sqlite.prepare('SELECT * FROM prod_boms WHERE id = ?').get(bomId) as BomRow | undefined) ?? null;
}

export function bomLines(sqlite: Database.Database, bomId: string): BomLineRow[] {
  return sqlite.prepare('SELECT * FROM prod_bom_lines WHERE bom_id = ? ORDER BY unit, component_product_id').all(bomId) as BomLineRow[];
}

/**
 * Planned quantity for a batch: component qty times target times the scrap
 * allowance, rounded up to a whole unit because StockPort reserves integers.
 */
export function plannedQty(qty: number, targetQty: number, scrapBp: number): number {
  return Math.ceil(qty * targetQty * ((10000 + scrapBp) / 10000) - 1e-9);
}

/**
 * PR-02: saving a BOM replaces the active one. The old row stays for history but
 * is deactivated, so the partial unique index still allows exactly one active
 * BOM per product. Lines are normalized rows, never JSON.
 */
export function saveBom(
  sqlite: Database.Database,
  input: SaveBomInput,
  now = new Date(),
): PortResult<{ bomId: string; replacedBomId: string | null }> {
  if (input.lines.length === 0) return fail('conflict', 'a BOM needs at least one component');

  const product = sqlite.prepare('SELECT id FROM core_products WHERE id = ?').get(input.productId) as
    | { id: string }
    | undefined;
  if (!product) return fail('conflict', `unknown product: ${input.productId}`);

  const seen = new Set<string>();
  for (const line of input.lines) {
    if (!Number.isFinite(line.qty) || line.qty <= 0) return fail('conflict', 'component qty must be positive');
    const scrap = line.scrapBp ?? 0;
    if (!Number.isInteger(scrap) || scrap < 0 || scrap > 10000) {
      return fail('conflict', 'scrap must be an integer between 0 and 10000 basis points');
    }
    if ((line.unit ?? 'pcs').trim() === '') return fail('conflict', 'component unit is required');
    if (line.componentProductId === input.productId) return fail('conflict', 'a product cannot contain itself');
    if (seen.has(line.componentProductId)) return fail('conflict', `duplicate component: ${line.componentProductId}`);
    seen.add(line.componentProductId);
    const component = sqlite.prepare('SELECT id FROM core_products WHERE id = ?').get(line.componentProductId) as
      | { id: string }
      | undefined;
    if (!component) return fail('conflict', `unknown component: ${line.componentProductId}`);
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const current = activeBom(tx.sqlite, input.productId);
    if (current) {
      tx.sqlite.prepare('UPDATE prod_boms SET active = 0, updated_at = ? WHERE id = ?').run(ts, current.id);
    }
    const bomId = randomUUID();
    tx.sqlite
      .prepare('INSERT INTO prod_boms (id, product_id, active, yield_note, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)')
      .run(bomId, input.productId, input.yieldNote ?? null, ts, ts);
    for (const line of input.lines) {
      tx.sqlite
        .prepare(
          'INSERT INTO prod_bom_lines (id, bom_id, component_product_id, qty, scrap_bp, unit) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(randomUUID(), bomId, line.componentProductId, line.qty, line.scrapBp ?? 0, (line.unit ?? 'pcs').trim());
    }
    return ok({ bomId, replacedBomId: current?.id ?? null });
  });
}

export function bomHistory(sqlite: Database.Database, productId: string): BomRow[] {
  return sqlite.prepare('SELECT * FROM prod_boms WHERE product_id = ? ORDER BY created_at DESC, id').all(productId) as BomRow[];
}
