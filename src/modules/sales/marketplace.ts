import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { hasAddon } from '../../core/license/license';
import { normalizeMarketplaceOrder } from '../../core/marketplace/normalize';
import type { CatalogPort } from '../../core/ports/catalog';
import type { LocationPort } from '../../core/ports/location';
import type { PartyPort } from '../../core/ports/party';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { StockPort } from '../../core/ports/stock';
import { confirmOrder } from './confirm';
import { createOrder } from './orders';

export interface MarketplacePorts {
  catalog: CatalogPort;
  party: PartyPort;
  /** Warehouse absent means the order is ingested without a reservation. */
  stock?: StockPort;
  location?: LocationPort;
}

export interface MarketplaceIngestInput {
  payload: unknown;
  actorUserId: string;
}

export interface MarketplaceResult {
  orderId: string | null;
  number: string | null;
  created: boolean;
  unknownSkus: string[];
  reservationId: string | null;
  stockVerified: boolean;
}

interface MarketplaceRow {
  id: string;
  marketplace: string;
  marketplace_order_id: string;
  order_id: string | null;
  status: 'pending' | 'ingested' | 'failed';
  total_idr: number;
  created_at: string;
  updated_at: string;
}

function findRow(
  sqlite: Database.Database,
  marketplace: string,
  marketplaceOrderId: string,
): MarketplaceRow | null {
  return (
    (sqlite
      .prepare('SELECT * FROM sales_marketplace_orders WHERE marketplace = ? AND marketplace_order_id = ?')
      .get(marketplace, marketplaceOrderId) as MarketplaceRow | undefined) ?? null
  );
}

function release(sqlite: Database.Database, id: string): void {
  sqlite.prepare('DELETE FROM sales_marketplace_orders WHERE id = ? AND status = ?').run(id, 'pending');
}

function ensureChannel(sqlite: Database.Database, marketplace: string, now: Date): string {
  const existing = sqlite.prepare('SELECT id FROM sales_channels WHERE name = ?').get(marketplace) as
    | { id: string }
    | undefined;
  if (existing) return existing.id;
  const id = randomUUID();
  const ts = now.toISOString();
  sqlite
    .prepare(
      `INSERT INTO sales_channels (id, name, type, fee_percent_bp, active, created_at, updated_at)
       VALUES (?, ?, 'marketplace', 0, 1, ?, ?)`,
    )
    .run(id, marketplace, ts, ts);
  return id;
}

function existingResult(row: MarketplaceRow): MarketplaceResult {
  return {
    orderId: row.order_id,
    number: null,
    created: false,
    unknownSkus: [],
    reservationId: null,
    stockVerified: false,
  };
}

/**
 * SL-11: one marketplace order becomes one Sales order. The marketplace and its
 * id are unique, so a replay returns the stored result. Every line resolves by
 * SKU; unknown SKUs are reported per row and skipped. A confirmed order reserves
 * stock when the warehouse ports are present.
 */
export async function ingestMarketplaceOrder(
  sqlite: Database.Database,
  ports: MarketplacePorts,
  input: MarketplaceIngestInput,
  now = new Date(),
): Promise<PortResult<MarketplaceResult>> {
  if (!hasAddon('SL-11')) return fail('unavailable', 'marketplace add-on is not licensed');

  const parsed = normalizeMarketplaceOrder(input.payload);
  if (!parsed.order) return fail('conflict', parsed.error ?? 'invalid marketplace payload');
  const payload = parsed.order;

  const existing = findRow(sqlite, payload.marketplace, payload.marketplaceOrderId);
  if (existing && existing.status === 'ingested' && existing.order_id) {
    const order = sqlite.prepare('SELECT number FROM sales_orders WHERE id = ?').get(existing.order_id) as
      | { number: string }
      | undefined;
    return ok({ ...existingResult(existing), number: order?.number ?? null });
  }
  if (existing && existing.status === 'pending') return fail('conflict', 'this marketplace order is already being ingested');

  const claimId = randomUUID();
  const claimedAt = now.toISOString();
  try {
    sqlite
      .prepare(
        `INSERT INTO sales_marketplace_orders
          (id, marketplace, marketplace_order_id, status, total_idr, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(claimId, payload.marketplace, payload.marketplaceOrderId, payload.totalIdr, claimedAt, claimedAt);
  } catch {
    const raced = findRow(sqlite, payload.marketplace, payload.marketplaceOrderId);
    if (raced?.status === 'ingested' && raced.order_id) return ok(existingResult(raced));
    return fail('conflict', 'this marketplace order is already being ingested');
  }

  const resolved = await ports.party.resolve({ phone: payload.buyerPhone });
  if (!resolved.ok) {
    release(sqlite, claimId);
    return resolved as PortResult<never>;
  }
  if (!resolved.data) {
    const created = withTx(sqlite, (tx) =>
      ports.party.create(
        { name: payload.buyerName, phone: payload.buyerPhone, type: 'customer' },
        tx,
      ),
    );
    if (!created.ok) {
      release(sqlite, claimId);
      return created as PortResult<never>;
    }
  }

  const channelId = ensureChannel(sqlite, payload.marketplace, now);
  const unknownSkus: string[] = [];
  const lines: Array<{ productId: string; qty: number; unitPriceIdr: number }> = [];
  for (const item of payload.items) {
    const product = await ports.catalog.getBySku(item.sku);
    if (!product.ok) {
      unknownSkus.push(item.sku);
      continue;
    }
    lines.push({ productId: product.data.productId, qty: item.qty, unitPriceIdr: item.unitPriceIdr });
  }

  if (lines.length === 0) {
    release(sqlite, claimId);
    return fail('conflict', `no known SKU in the order: ${unknownSkus.join(', ')}`);
  }

  const created = await createOrder(
    sqlite,
    { catalog: ports.catalog, party: ports.party },
    {
      party: { phone: payload.buyerPhone },
      channelId,
      lines,
      actorUserId: input.actorUserId,
      actorRole: 'owner',
      source: 'marketplace',
      note: `${payload.marketplace} ${payload.marketplaceOrderId}`,
    },
    now,
  );
  if (!created.ok) {
    release(sqlite, claimId);
    return created as PortResult<never>;
  }

  const confirmed = await confirmOrder(
    sqlite,
    { stock: ports.stock, location: ports.location },
    { orderId: created.data.orderId, actorUserId: input.actorUserId },
    now,
  );
  if (!confirmed.ok) {
    release(sqlite, claimId);
    return confirmed as PortResult<never>;
  }

  sqlite
    .prepare("UPDATE sales_marketplace_orders SET status = 'ingested', order_id = ?, updated_at = ? WHERE id = ?")
    .run(created.data.orderId, now.toISOString(), claimId);

  return ok({
    orderId: created.data.orderId,
    number: created.data.number,
    created: true,
    unknownSkus,
    reservationId: confirmed.data.reservationId,
    stockVerified: confirmed.data.stockVerified,
  });
}
