import type Database from 'better-sqlite3';
import type { OrderRow } from './schema';

export interface Range {
  from?: string;
  to?: string;
}

export interface SalesTotals {
  orders: number;
  revenueIdr: number;
  hppIdr: number;
  feeIdr: number;
  discountIdr: number;
  marginIdr: number;
}

export interface ProductReportRow {
  productId: string;
  sku: string;
  name: string;
  qty: number;
  revenueIdr: number;
  hppIdr: number;
  marginIdr: number;
}

export interface ChannelReportRow {
  channelId: string | null;
  name: string;
  orders: number;
  revenueIdr: number;
  feeIdr: number;
}

/** Paid and fulfilled only. A draft or confirmed order is not revenue yet. */
const BOOKED = "o.status IN ('paid', 'fulfilled')";

function rangeSql(range: Range): { clause: string; params: string[] } {
  const params: string[] = [];
  let clause = BOOKED;
  if (range.from) {
    clause += ' AND o.paid_at >= ?';
    params.push(range.from);
  }
  if (range.to) {
    clause += ' AND o.paid_at <= ?';
    params.push(range.to);
  }
  return { clause, params };
}

export function salesTotals(sqlite: Database.Database, range: Range = {}): SalesTotals {
  const { clause, params } = rangeSql(range);
  const row = sqlite
    .prepare(
      `SELECT COUNT(*) AS orders,
              COALESCE(SUM(o.total_idr), 0) AS revenue,
              COALESCE(SUM(o.hpp_idr), 0) AS hpp,
              COALESCE(SUM(o.fee_idr), 0) AS fee,
              COALESCE(SUM(o.discount_idr), 0) AS discount,
              COALESCE(SUM(o.net_profit_idr), 0) AS margin
       FROM sales_orders o WHERE ${clause}`,
    )
    .get(...params) as { orders: number; revenue: number; hpp: number; fee: number; discount: number; margin: number };
  return {
    orders: row.orders,
    revenueIdr: row.revenue,
    hppIdr: row.hpp,
    feeIdr: row.fee,
    discountIdr: row.discount,
    marginIdr: row.margin,
  };
}

export function byProduct(sqlite: Database.Database, range: Range = {}): ProductReportRow[] {
  const { clause, params } = rangeSql(range);
  const rows = sqlite
    .prepare(
      `SELECT i.product_id, i.sku_snapshot AS sku, i.name_snapshot AS name,
              SUM(i.qty) AS qty,
              SUM(i.line_total_idr) AS revenue,
              SUM(i.unit_hpp_idr * i.qty) AS hpp
       FROM sales_order_items i JOIN sales_orders o ON o.id = i.order_id
       WHERE ${clause}
       GROUP BY i.product_id, i.sku_snapshot, i.name_snapshot
       ORDER BY revenue DESC, i.sku_snapshot`,
    )
    .all(...params) as Array<{ product_id: string; sku: string; name: string; qty: number; revenue: number; hpp: number }>;
  return rows.map((row) => ({
    productId: row.product_id,
    sku: row.sku,
    name: row.name,
    qty: row.qty,
    revenueIdr: row.revenue,
    hppIdr: row.hpp,
    marginIdr: row.revenue - row.hpp,
  }));
}

export function byChannel(sqlite: Database.Database, range: Range = {}): ChannelReportRow[] {
  const { clause, params } = rangeSql(range);
  const rows = sqlite
    .prepare(
      `SELECT o.channel_id, COALESCE(c.name, 'Tanpa kanal') AS name,
              COUNT(*) AS orders,
              SUM(o.total_idr) AS revenue,
              SUM(o.fee_idr) AS fee
       FROM sales_orders o LEFT JOIN sales_channels c ON c.id = o.channel_id
       WHERE ${clause}
       GROUP BY o.channel_id
       ORDER BY revenue DESC, name`,
    )
    .all(...params) as Array<{ channel_id: string | null; name: string; orders: number; revenue: number; fee: number }>;
  return rows.map((row) => ({
    channelId: row.channel_id,
    name: row.name,
    orders: row.orders,
    revenueIdr: row.revenue,
    feeIdr: row.fee,
  }));
}

export function bookedOrders(sqlite: Database.Database, range: Range = {}): OrderRow[] {
  const { clause, params } = rangeSql(range);
  return sqlite
    .prepare(`SELECT o.* FROM sales_orders o WHERE ${clause} ORDER BY o.paid_at DESC, o.number DESC`)
    .all(...params) as OrderRow[];
}

export function reportCsv(totals: SalesTotals, products: ProductReportRow[]): string {
  const escape = (value: string | number): string => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [
    ['scope', 'sku', 'name', 'qty', 'revenue_idr', 'hpp_idr', 'margin_idr'].join(','),
    [
      'total',
      '',
      '',
      '',
      totals.revenueIdr,
      totals.hppIdr,
      totals.marginIdr,
    ]
      .map(escape)
      .join(','),
  ];
  for (const row of products) {
    lines.push(['product', row.sku, row.name, row.qty, row.revenueIdr, row.hppIdr, row.marginIdr].map(escape).join(','));
  }
  return lines.join('\n');
}
