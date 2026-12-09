import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import type { Role } from '../../core/auth/permissions';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { nextDocumentNumber } from '../../core/numbering/numbering';
import type { CatalogPort, CatalogProduct } from '../../core/ports/catalog';
import type { PartyPort } from '../../core/ports/party';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { enqueueOutbox } from '../../core/outbox/outbox';
import type { ChannelRow, OrderItemRow, OrderRow } from './schema';

export interface OrderLineInput {
  productId: string;
  qty: number;
  unitPriceIdr?: number;
  discountIdr?: number;
}

export interface CreateOrderInput {
  party: { phone?: string; email?: string };
  channelId?: string | null;
  lines: OrderLineInput[];
  actorUserId: string;
  actorRole: Role;
  note?: string | null;
  source?: string;
}

export interface CreatedOrder {
  orderId: string;
  number: string;
  subtotalIdr: number;
  discountIdr: number;
  feeIdr: number;
  hppIdr: number;
  totalIdr: number;
  netProfitIdr: number;
}

export interface OrderPorts {
  catalog: CatalogPort;
  party: PartyPort;
}

/**
 * SL-01, SL-04, SL-05: resolve the party and every product through ports, snap
 * price and HPP, and write the order, its lines, the audit row, and the created
 * event in one transaction. A price other than the catalog price needs owner.
 */
export async function createOrder(
  sqlite: Database.Database,
  ports: OrderPorts,
  input: CreateOrderInput,
  now = new Date(),
): Promise<PortResult<CreatedOrder>> {
  if (input.lines.length === 0) return fail('conflict', 'order needs at least one line');

  for (const line of input.lines) {
    if (!Number.isInteger(line.qty) || line.qty <= 0) return fail('conflict', 'line qty must be a positive integer');
    if (line.discountIdr !== undefined && (!Number.isInteger(line.discountIdr) || line.discountIdr < 0)) {
      return fail('conflict', 'line discount must be a non-negative integer');
    }
    if (line.unitPriceIdr !== undefined && (!Number.isInteger(line.unitPriceIdr) || line.unitPriceIdr < 0)) {
      return fail('conflict', 'line price must be a non-negative integer');
    }
  }

  const party = await ports.party.resolve(input.party);
  if (!party.ok) return party as PortResult<never>;
  if (!party.data) return fail('conflict', 'party not found');
  if (party.data.type !== 'customer' && party.data.type !== 'both') return fail('conflict', 'party is not a customer');
  const customer = party.data;

  const products: CatalogProduct[] = [];
  for (const line of input.lines) {
    const product = await ports.catalog.get(line.productId);
    if (!product.ok) return fail('conflict', `product unavailable: ${line.productId}`);
    if (!product.data.active) return fail('conflict', `product is inactive: ${line.productId}`);
    products.push(product.data);
  }

  let channel: ChannelRow | null = null;
  if (input.channelId) {
    const row = sqlite.prepare('SELECT * FROM sales_channels WHERE id = ?').get(input.channelId) as
      | ChannelRow
      | undefined;
    if (!row || row.active !== 1) return fail('conflict', `unknown channel: ${input.channelId}`);
    channel = row;
  }

  const priced = input.lines.map((line, index) => {
    const product = products[index];
    const override = line.unitPriceIdr !== undefined && line.unitPriceIdr !== product.priceIdr;
    const unitPrice = line.unitPriceIdr ?? product.priceIdr;
    const gross = unitPrice * line.qty;
    const discount = line.discountIdr ?? 0;
    return { line, product, override, unitPrice, gross, discount, lineTotal: gross - discount };
  });

  if (priced.some((entry) => entry.override && input.actorRole !== 'owner')) {
    return fail('conflict', 'price override requires the owner role');
  }
  for (const entry of priced) {
    if (entry.gross < entry.discount) return fail('conflict', 'line discount exceeds line total');
  }

  const subtotalIdr = priced.reduce((sum, entry) => sum + entry.gross, 0);
  const discountIdr = priced.reduce((sum, entry) => sum + entry.discount, 0);
  const totalIdr = subtotalIdr - discountIdr;
  const hppIdr = priced.reduce((sum, entry) => sum + entry.product.hppIdr * entry.line.qty, 0);
  const feeIdr = channel ? Math.round((totalIdr * channel.fee_percent_bp) / 10000) : 0;
  const netProfitIdr = totalIdr - hppIdr - feeIdr;

  const orderId = randomUUID();
  const ts = now.toISOString();

  return withTx(sqlite, (tx) => {
    const number = nextDocumentNumber(tx, { documentType: 'sales_order', prefix: 'SO-' });
    if (!number.ok) return number as PortResult<never>;

    tx.sqlite
      .prepare(
        `INSERT INTO sales_orders
          (id, number, party_id, channel_id, status, subtotal_idr, discount_idr, fee_idr, hpp_idr, total_idr,
           net_profit_idr, source, created_by, created_at, updated_at, note)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderId,
        number.data.value,
        customer.partyId,
        channel?.id ?? null,
        subtotalIdr,
        discountIdr,
        feeIdr,
        hppIdr,
        totalIdr,
        netProfitIdr,
        input.source ?? 'manual',
        input.actorUserId,
        ts,
        ts,
        input.note ?? null,
      );

    priced.forEach((entry) => {
      tx.sqlite
        .prepare(
          `INSERT INTO sales_order_items
            (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr,
             discount_idr, line_total_idr, price_overridden)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          orderId,
          entry.product.productId,
          entry.product.sku,
          entry.product.name,
          entry.line.qty,
          entry.unitPrice,
          entry.product.hppIdr,
          entry.discount,
          entry.lineTotal,
          entry.override ? 1 : 0,
        );
    });

    appendAudit(
      tx,
      {
        moduleId: 'sales',
        actorUserId: input.actorUserId,
        action: 'sales.order.created',
        entityType: 'order',
        entityId: orderId,
        metadata: { number: number.data.value, totalIdr },
      },
      now,
    );

    enqueueOutbox(
      tx,
      makeEnvelope({
        event: 'sales.order.created',
        data: { orderId, partyId: customer.partyId, totalIdr },
        moduleId: 'sales',
        actorUserId: input.actorUserId,
        eventId: randomUUID(),
        occurredAt: ts,
      }),
      'bus',
      now,
    );

    return ok({
      orderId,
      number: number.data.value,
      subtotalIdr,
      discountIdr,
      feeIdr,
      hppIdr,
      totalIdr,
      netProfitIdr,
    });
  });
}

export function getOrder(sqlite: Database.Database, orderId: string): OrderRow | null {
  return (sqlite.prepare('SELECT * FROM sales_orders WHERE id = ?').get(orderId) as OrderRow | undefined) ?? null;
}

export function orderItems(sqlite: Database.Database, orderId: string): OrderItemRow[] {
  return sqlite.prepare('SELECT * FROM sales_order_items WHERE order_id = ? ORDER BY sku_snapshot').all(orderId) as OrderItemRow[];
}

export function listOrders(sqlite: Database.Database, limit = 100): OrderRow[] {
  return sqlite.prepare('SELECT * FROM sales_orders ORDER BY created_at DESC, id LIMIT ?').all(limit) as OrderRow[];
}
