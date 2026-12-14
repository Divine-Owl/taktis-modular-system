import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { listAudit } from '@/core/audit/audit';
import { hashPassword } from '@/core/auth/password';
import { createSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { findProductBySku } from '@/core/catalog/catalog';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { BUSINESS_ID } from '@/core/db/schema/core';
import { outboxCount } from '@/core/outbox/outbox';
import { resolveSupplierPrefix } from '@/core/parties/prefixes';
import { getLevel } from '@/modules/warehouse/ledger';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { getReceipt, listReceiptLines } from '@/modules/warehouse/receipts';
import { POST as createReceiptRoute } from '@/app/api/warehouse/receipts/route';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const TS = new Date('2026-12-14T00:00:00.000Z');

function setupFixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
    ],
  });
  const { sqlite, file } = handle;
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = file;
  setDatabase(sqlite, file);

  const ts = TS.toISOString();
  sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(BUSINESS_ID, 'Toko Uji', ts, ts);

  const pw = hashPassword('secret123');
  sqlite
    .prepare(
      'INSERT INTO core_users (id, business_id, email, password_hash, name, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    )
    .run('owner-1', BUSINESS_ID, 'owner@test.local', pw, 'Owner', 'owner', ts, ts);
  sqlite
    .prepare(
      'INSERT INTO core_users (id, business_id, email, password_hash, name, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
    )
    .run('staff-1', BUSINESS_ID, 'staff@test.local', pw, 'Staff Budi', 'staff', ts, ts);

  const ownerToken = createSession(sqlite, 'owner-1');
  const staffToken = createSession(sqlite, 'staff-1');

  return {
    ...handle,
    ownerCookie: `${SESSION_COOKIE}=${ownerToken}`,
    staffCookie: `${SESSION_COOKIE}=${staffToken}`,
    cleanup() {
      resetDatabase();
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      handle.cleanup();
    },
  };
}

test('staff atomic receipt creates supplier, prefix, product, stock, audits, and 1 combined owner alert', async () => {
  const { sqlite, staffCookie, cleanup } = setupFixture();
  try {
    const res = await createReceiptRoute(
      new Request('http://localhost/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: staffCookie },
        body: JSON.stringify({
          locationId: DEFAULT_LOCATION_ID,
          reference: 'SJ-MTA-001',
          idempotencyKey: 'atomic-1',
          bindPrefix: {
            prefix: 'mta-',
            newSupplier: { name: 'PT Maju Terus Abadi', phone: '081299990001' },
          },
          lines: [
            {
              newProduct: {
                sku: 'MTA-001',
                name: 'Baut Baja 10mm',
                minQty: 10,
                packLabel: 'dus',
                unitsPerPack: 12,
              },
              packs: 2,
              unitsPerPack: 12,
              looseUnits: 3,
              costPerUnit: 5000,
            },
          ],
        }),
      }),
    );

    assert.equal(res.status, 201);
    const body = (await res.json()) as {
      receiptId: string;
      supplierPartyId: string;
      movements: number;
    };
    assert.equal(body.movements, 1);

    const resolved = resolveSupplierPrefix(sqlite, 'MTA-999');
    assert.equal(resolved.matched, true);
    if (resolved.matched) {
      assert.equal(resolved.supplier.id, body.supplierPartyId);
      assert.equal(resolved.supplier.name, 'PT Maju Terus Abadi');
    }

    const product = findProductBySku(sqlite, 'mta-001');
    assert.ok(product);
    assert.equal(product.min_qty, 10);
    assert.equal(product.pack_label, 'dus');
    assert.equal(product.units_per_pack, 12);

    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, product.id)?.on_hand, 27);
    assert.ok(getReceipt(sqlite, body.receiptId));
    assert.equal(listReceiptLines(sqlite, body.receiptId)[0]?.qty, 27);

    const audits = listAudit(sqlite);
    assert.equal(audits.length, 3);
    assert.deepEqual(
      audits.map((a) => a.action).sort(),
      ['prefix_bound', 'product_created', 'supplier_created'],
    );
    assert.equal(outboxCount(sqlite, 'pending'), 1);
  } finally {
    cleanup();
  }
});

test('owner atomic receipt commits everything with 0 owner alerts', async () => {
  const { sqlite, ownerCookie, cleanup } = setupFixture();
  try {
    const res = await createReceiptRoute(
      new Request('http://localhost/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          reference: 'SJ-OWN-001',
          idempotencyKey: 'atomic-owner-1',
          bindPrefix: {
            prefix: 'OWN-',
            newSupplier: { name: 'CV Pemilik Sendiri' },
          },
          newProducts: [
            { sku: 'OWN-01', name: 'Kabel 10m', unitsPerPack: 5, packLabel: 'roll', minQty: 2 },
          ],
          lines: [
            {
              sku: 'OWN-01',
              packs: 3,
              unitsPerPack: 5,
              looseUnits: 1,
              costPerUnit: 20000,
            },
          ],
        }),
      }),
    );

    assert.equal(res.status, 201);
    const product = findProductBySku(sqlite, 'OWN-01');
    assert.ok(product);
    assert.equal(getLevel(sqlite, DEFAULT_LOCATION_ID, product.id)?.on_hand, 16);
    assert.equal(listAudit(sqlite).length, 3);
    assert.equal(outboxCount(sqlite), 0);
  } finally {
    cleanup();
  }
});

test('failing receipt line validation rolls back inline newSupplier, bindPrefix, and newProduct', async () => {
  const { sqlite, staffCookie, cleanup } = setupFixture();
  try {
    const res = await createReceiptRoute(
      new Request('http://localhost/api/warehouse/receipts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: staffCookie },
        body: JSON.stringify({
          reference: 'SJ-FAIL-001',
          idempotencyKey: 'atomic-fail-1',
          bindPrefix: {
            prefix: 'FAIL-',
            newSupplier: { name: 'PT Harus Rollback' },
          },
          lines: [
            {
              newProduct: { sku: 'FAIL-001', name: 'Produk Bagus' },
              packs: 1,
              unitsPerPack: 10,
              costPerUnit: 1000,
            },
            {
              productId: 'non-existent-product-id',
              packs: 1,
              unitsPerPack: 5,
              costPerUnit: 1000,
            },
          ],
        }),
      }),
    );

    assert.equal(res.status >= 400, true);
    const parties = sqlite.prepare('SELECT COUNT(*) AS n FROM core_parties').get() as { n: number };
    const prefixes = sqlite.prepare('SELECT COUNT(*) AS n FROM core_supplier_prefixes').get() as { n: number };
    const products = sqlite.prepare('SELECT COUNT(*) AS n FROM core_products').get() as { n: number };
    const receipts = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_receipts').get() as { n: number };
    const movements = sqlite.prepare('SELECT COUNT(*) AS n FROM wh_stock_movements').get() as { n: number };

    assert.equal(parties.n, 0);
    assert.equal(prefixes.n, 0);
    assert.equal(products.n, 0);
    assert.equal(receipts.n, 0);
    assert.equal(movements.n, 0);
    assert.equal(listAudit(sqlite).length, 0);
    assert.equal(outboxCount(sqlite), 0);
  } finally {
    cleanup();
  }
});
