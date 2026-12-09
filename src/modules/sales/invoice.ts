import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { nextDocumentNumber } from '../../core/numbering/numbering';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { getSettings } from '../../core/settings/settings';
import { getOrder, orderItems } from './orders';
import type { OrderItemRow, OrderRow } from './schema';

export interface InvoiceRow {
  id: string;
  order_id: string;
  number: string;
  tax_rate_bp: number;
  tax_idr: number;
  total_idr: number;
  issued_at: string;
}

export interface InvoiceView {
  invoice: InvoiceRow;
  order: OrderRow;
  items: OrderItemRow[];
  business: { name: string; address: string | null; phone: string | null; receiptHeader: string | null };
  taxBp: number;
  netIdr: number;
}

/** Tax is inclusive: the invoice total is exactly the order total. */
export function taxPortion(totalIdr: number, taxRateBp: number): number {
  if (taxRateBp <= 0) return 0;
  return Math.round((totalIdr * taxRateBp) / (10000 + taxRateBp));
}

export function findInvoice(sqlite: Database.Database, orderId: string): InvoiceRow | null {
  return (sqlite.prepare('SELECT * FROM sales_invoices WHERE order_id = ?').get(orderId) as InvoiceRow | undefined) ?? null;
}

/**
 * SL-08: the invoice number and the tax rate are captured once. A reprint reads
 * the stored row, so changing the business tax rate or a price afterwards does
 * not alter an issued invoice.
 */
export function issueInvoice(
  sqlite: Database.Database,
  orderId: string,
  now = new Date(),
): PortResult<InvoiceRow> {
  const existing = findInvoice(sqlite, orderId);
  if (existing) return ok(existing);

  const order = getOrder(sqlite, orderId);
  if (!order) return fail('conflict', 'order not found');
  if (order.status === 'draft' || order.status === 'cancelled') {
    return fail('conflict', `an ${order.status} order cannot be invoiced`);
  }

  const taxBp = getSettings(sqlite).tax_rate_bp;
  const taxIdr = taxPortion(order.total_idr, taxBp);

  return withTx(sqlite, (tx) => {
    const number = nextDocumentNumber(tx, { documentType: 'sales_invoice', prefix: 'INV-' });
    if (!number.ok) return number as PortResult<never>;
    const id = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO sales_invoices (id, order_id, number, tax_rate_bp, tax_idr, total_idr, issued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, orderId, number.data.value, taxBp, taxIdr, order.total_idr, now.toISOString());
    return ok({
      id,
      order_id: orderId,
      number: number.data.value,
      tax_rate_bp: taxBp,
      tax_idr: taxIdr,
      total_idr: order.total_idr,
      issued_at: now.toISOString(),
    });
  });
}

/** Issues once if needed, then returns everything the printed page renders. */
export function invoiceView(sqlite: Database.Database, orderId: string, now = new Date()): PortResult<InvoiceView> {
  const issued = issueInvoice(sqlite, orderId, now);
  if (!issued.ok) return issued as PortResult<never>;
  const order = getOrder(sqlite, orderId);
  if (!order) return fail('conflict', 'order not found');
  const settings = getSettings(sqlite);
  return ok({
    invoice: issued.data,
    order,
    items: orderItems(sqlite, orderId),
    business: {
      name: settings.name,
      address: settings.address,
      phone: settings.phone,
      receiptHeader: settings.receipt_header,
    },
    taxBp: issued.data.tax_rate_bp,
    netIdr: issued.data.total_idr - issued.data.tax_idr,
  });
}
