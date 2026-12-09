import type Database from 'better-sqlite3';
import type { MovementRow } from './schema';

export interface ValuationRow {
  location_id: string;
  location_name: string;
  product_id: string;
  sku: string;
  name: string;
  on_hand: number;
  hpp_idr: number;
  value_idr: number;
}

export interface MovementHistoryRow extends MovementRow {
  sku: string;
  name: string;
  location_name: string;
}

/** WH-10: stock value is on_hand times Core's HPP, per location. */
export function stockValuation(sqlite: Database.Database, locationId?: string): ValuationRow[] {
  const where = locationId ? 'WHERE l.location_id = ?' : '';
  const statement = sqlite.prepare(
    `SELECT l.location_id, loc.name AS location_name, l.product_id, p.sku, p.name,
            l.on_hand, p.hpp_idr, l.on_hand * p.hpp_idr AS value_idr
     FROM wh_stock_levels l
     JOIN wh_locations loc ON loc.id = l.location_id
     JOIN core_products p ON p.id = l.product_id
     ${where}
     ORDER BY loc.name, p.name, l.product_id`,
  );
  return (locationId ? statement.all(locationId) : statement.all()) as ValuationRow[];
}

export function totalValue(rows: ValuationRow[]): number {
  return rows.reduce((sum, row) => sum + row.value_idr, 0);
}

/** WH-10: movement history for one product, ordered by time then id. */
export function movementHistory(
  sqlite: Database.Database,
  productId: string,
  options: { locationId?: string; limit?: number } = {},
): MovementHistoryRow[] {
  const where = options.locationId ? 'AND m.location_id = ?' : '';
  const params: Array<string | number> = options.locationId ? [productId, options.locationId] : [productId];
  params.push(options.limit ?? 200);
  return sqlite
    .prepare(
      `SELECT m.*, p.sku, p.name, loc.name AS location_name
       FROM wh_stock_movements m
       JOIN core_products p ON p.id = m.product_id
       JOIN wh_locations loc ON loc.id = m.location_id
       WHERE m.product_id = ? ${where}
       ORDER BY m.created_at, m.id
       LIMIT ?`,
    )
    .all(...params) as MovementHistoryRow[];
}

function csvField(text: string): string {
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const VALUATION_CSV_HEADER = [
  'location',
  'sku',
  'name',
  'on_hand',
  'hpp_idr',
  'value_idr',
] as const;

/** WH-10: the export is the table. Numeric columns are bare integers. */
export function valuationCsv(rows: ValuationRow[]): string {
  const lines = [VALUATION_CSV_HEADER.join(',')];
  for (const row of rows) {
    lines.push(
      [
        csvField(row.location_name),
        csvField(row.sku),
        csvField(row.name),
        String(row.on_hand),
        String(row.hpp_idr),
        String(row.value_idr),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
