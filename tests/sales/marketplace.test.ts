import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { addonGate } from '@/core/license/guard';
import { hasAddon, setLicenseState } from '@/core/license/license';
import { createCatalogPort, createPartyPort } from '@/core/parties/ports';
import type { LocationPort } from '@/core/ports/location';
import { ok } from '@/core/ports/result';
import type { StockPort } from '@/core/ports/stock';
import { getOrder, orderItems } from '@/modules/sales/orders';
import { ingestMarketplaceOrder } from '@/modules/sales/marketplace';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');
const LOCATION = 'loc-1';

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['warehouse', 'sales'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['SL-11']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
    addons,
  });
  createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', priceIdr: 50000, hppIdr: 30000 }, TS);
  return {
    ...handle,
    ports: { catalog: createCatalogPort(handle.sqlite), party: createPartyPort(handle.sqlite) },
  };
}

function stock(seen: Array<{ refId: string; items: Array<{ productId: string; qty: number }> }>): StockPort {
  return {
    async getAvailability() {
      return ok({ onHand: 20, reserved: 0, available: 20 });
    },
    reserve(input) {
      seen.push({ refId: input.refId, items: input.items });
      return ok({ reservationId: 'r-1' });
    },
    release() {
      return ok(undefined);
    },
    consume() {
      return ok(undefined);
    },
    receive() {
      return ok(undefined);
    },
  };
}

const location: LocationPort = {
  async default() {
    return ok({ locationId: LOCATION, name: 'Gudang' });
  },
  async list() {
    return ok([{ locationId: LOCATION, name: 'Gudang', active: true }]);
  },
};

function payload(overrides: Record<string, unknown> = {}) {
  return {
    marketplace: 'Shopee',
    orderId: 'SP-1',
    buyerName: 'Budi',
    buyerPhone: '081200000400',
    items: [{ sku: 'K-1', qty: 2, priceIdr: 45000 }],
    ...overrides,
  };
}

function tables(sqlite: ReturnType<typeof fixture>['sqlite']): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  ).map((row) => row.name);
}

test('off: no marketplace table and no endpoint', async () => {
  license([]);
  const { sqlite, ports, cleanup } = fixture([]);
  try {
    assert.equal(tables(sqlite).includes('sales_marketplace_orders'), false);
    assert.equal(hasAddon('SL-11'), false);
    assert.equal(addonGate(hasAddon('SL-11')).ok, false);
    const result = await ingestMarketplaceOrder(sqlite, ports, { payload: payload(), actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('on: a marketplace order becomes a confirmed order tagged with its channel and reserves stock', async () => {
  license(['SL-11']);
  const { sqlite, ports, cleanup } = fixture();
  try {
    const reserved: Array<{ refId: string; items: Array<{ productId: string; qty: number }> }> = [];
    const result = await ingestMarketplaceOrder(
      sqlite,
      { ...ports, stock: stock(reserved), location },
      { payload: payload(), actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.created, true);
    assert.equal(result.data.unknownSkus.length, 0);
    assert.equal(result.data.stockVerified, true);
    assert.equal(result.data.reservationId, 'r-1');

    const order = getOrder(sqlite, result.data.orderId as string);
    assert.ok(order);
    assert.equal(order?.status, 'confirmed');
    assert.equal(order?.source, 'marketplace');
    assert.equal(order?.total_idr, 90000);
    const channel = sqlite.prepare('SELECT name, type FROM sales_channels WHERE id = ?').get(order?.channel_id) as {
      name: string;
      type: string;
    };
    assert.deepEqual(channel, { name: 'Shopee', type: 'marketplace' });
    assert.equal(reserved.length, 1);
    assert.deepEqual(reserved[0].items, [{ productId: orderItems(sqlite, order!.id)[0].product_id, qty: 2 }]);
    const row = sqlite.prepare('SELECT status, order_id FROM sales_marketplace_orders').get() as {
      status: string;
      order_id: string;
    };
    assert.equal(row.status, 'ingested');
    assert.equal(row.order_id, result.data.orderId);
  } finally {
    cleanup();
  }
});

test('a duplicate marketplace order id is ingested once', async () => {
  license(['SL-11']);
  const { sqlite, ports, cleanup } = fixture();
  try {
    const reserved: Array<{ refId: string; items: Array<{ productId: string; qty: number }> }> = [];
    const deps = { ...ports, stock: stock(reserved), location };
    const first = await ingestMarketplaceOrder(sqlite, deps, { payload: payload(), actorUserId: 'owner-1' }, TS);
    const second = await ingestMarketplaceOrder(sqlite, deps, { payload: payload(), actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(second.data.created, false);
    assert.equal(second.data.orderId, first.data.orderId);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_marketplace_orders').get() as { n: number }).n, 1);
    assert.equal(reserved.length, 1);
  } finally {
    cleanup();
  }
});

test('an unknown SKU is reported per row and the known row still lands', async () => {
  license(['SL-11']);
  const { sqlite, ports, cleanup } = fixture();
  try {
    const result = await ingestMarketplaceOrder(
      sqlite,
      ports,
      {
        payload: payload({
          items: [
            { sku: 'K-1', qty: 1, priceIdr: 45000 },
            { sku: 'TIDAK-ADA', qty: 2, priceIdr: 10000 },
          ],
        }),
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.deepEqual(result.data.unknownSkus, ['TIDAK-ADA']);
    assert.equal(orderItems(sqlite, result.data.orderId as string).length, 1);
  } finally {
    cleanup();
  }
});

test('an order with only unknown SKUs is refused and leaves no claim', async () => {
  license(['SL-11']);
  const { sqlite, ports, cleanup } = fixture();
  try {
    const result = await ingestMarketplaceOrder(
      sqlite,
      ports,
      { payload: payload({ items: [{ sku: 'TIDAK-ADA', qty: 1, priceIdr: 1000 }] }), actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message ?? '', /TIDAK-ADA/);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM sales_marketplace_orders').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});
