export interface MarketplaceLine {
  sku: string;
  qty: number;
  unitPriceIdr: number;
}

export interface NormalizedMarketplaceOrder {
  marketplace: string;
  marketplaceOrderId: string;
  buyerName: string;
  buyerPhone: string;
  items: MarketplaceLine[];
  totalIdr: number;
}

export interface MarketplaceParseResult {
  order?: NormalizedMarketplaceOrder;
  error?: string;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * SL-11: Core owns provider parsing. The module receives this neutral shape and
 * never reads the marketplace envelope.
 */
export function normalizeMarketplaceOrder(payload: unknown): MarketplaceParseResult {
  if (typeof payload !== 'object' || payload === null) return { error: 'payload must be an object' };
  const row = payload as Record<string, unknown>;

  const marketplace = text(row.marketplace);
  if (!marketplace) return { error: 'marketplace is required' };
  const marketplaceOrderId = text(row.orderId ?? row.order_id);
  if (!marketplaceOrderId) return { error: 'order id is required' };
  const buyerName = text(row.buyerName ?? row.buyer_name);
  if (!buyerName) return { error: 'buyer name is required' };
  const buyerPhone = text(row.buyerPhone ?? row.buyer_phone);
  if (!buyerPhone) return { error: 'buyer phone is required' };

  const rawItems = row.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { error: 'at least one item is required' };

  const items: MarketplaceLine[] = [];
  for (const raw of rawItems) {
    if (typeof raw !== 'object' || raw === null) return { error: 'each item must be an object' };
    const item = raw as Record<string, unknown>;
    const sku = text(item.sku);
    if (!sku) return { error: 'each item needs a sku' };
    const qty = item.qty;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty <= 0) {
      return { error: `item ${sku} needs a positive integer qty` };
    }
    const price = item.unitPriceIdr ?? item.priceIdr ?? item.price;
    if (typeof price !== 'number' || !Number.isInteger(price) || price < 0) {
      return { error: `item ${sku} needs a non-negative integer price` };
    }
    items.push({ sku, qty, unitPriceIdr: price });
  }

  return {
    order: {
      marketplace,
      marketplaceOrderId,
      buyerName,
      buyerPhone,
      items,
      totalIdr: items.reduce((sum, item) => sum + item.unitPriceIdr * item.qty, 0),
    },
  };
}
