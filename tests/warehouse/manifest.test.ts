import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { withTx } from '@/core/db/tx';
import { dashboardCards } from '@/core/dashboard/cards';
import { clearPartyMergePorts } from '@/core/parties/merge-registry';
import { createParty } from '@/core/parties/parties';
import { warehouseAccess } from '@/modules/warehouse/access';
import { DEFAULT_LOCATION_ID } from '@/modules/warehouse/locations';
import { postMovement } from '@/modules/warehouse/ledger';
import { manifest, warehouseCardSummary } from '@/modules/warehouse/manifest';
import { warehousePartyMergePort } from '@/modules/warehouse/ports/party-merge';
import { createReceipt } from '@/modules/warehouse/receipts';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const WH_DIR = join(import.meta.dirname, '../../drizzle/warehouse');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'warehouse', dir: WH_DIR },
    ],
  });
  const kain = createProduct(handle.sqlite, { sku: 'K-1', name: 'Kain', hppIdr: 1000 }, TS);
  const supplier = createParty(handle.sqlite, { name: 'PT Tekstil', phone: '081200000100', type: 'supplier' }, TS).party;
  return { ...handle, kain, supplier };
}

test('the manifest declares permissions, nav, card, jobs, events, and ports', () => {
  assert.equal(manifest.id, 'warehouse');
  assert.equal(manifest.schemaVersion, 2);
  assert.deepEqual(manifest.permissions.map((entry) => entry.key), ['warehouse.write']);
  assert.deepEqual(manifest.navItems.map((item) => item.href), ['/warehouse', '/warehouse/receipts']);
  assert.equal(manifest.dashboard?.label, 'Gudang');
  assert.deepEqual(manifest.jobs, []);
  assert.deepEqual(manifest.eventsProduced, [
    'warehouse.stock.low',
    'warehouse.stock.adjusted',
    'warehouse.stock.received',
  ]);
  assert.deepEqual(manifest.eventsConsumed, []);
  assert.deepEqual(manifest.portsProvided, ['StockPort', 'LocationPort', 'PartyMergePort']);
  assert.deepEqual(manifest.portsConsumed, ['CatalogPort', 'PartyPort']);
  assert.deepEqual(manifest.migrations, [{ file: '0001_init.sql' }, { file: '0002_opening_imports.sql' }]);
});

test('the dashboard card summary is computed by Warehouse', () => {
  const { sqlite, kain, cleanup } = fixture();
  try {
    withTx(sqlite, (tx) =>
      postMovement(
        tx,
        {
          productId: kain.id,
          locationId: DEFAULT_LOCATION_ID,
          delta: 3,
          reason: 'opening',
          sourceType: 'test',
          sourceId: 't',
          idempotencyKey: 'open',
          actorUserId: 'owner-1',
        },
        TS,
      ),
    );

    const summary = warehouseCardSummary(sqlite);
    assert.match(summary, /3 unit/);
    assert.match(summary, /Rp3\.000/);
    assert.match(summary, /1 stok rendah/);

    const cards = dashboardCards([manifest], ['warehouse'], sqlite);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].summary, summary);
    assert.equal(cards[0].href, '/warehouse');
    assert.deepEqual(dashboardCards([manifest], []), []);
  } finally {
    cleanup();
  }
});

test('the party merge port repoints receipts once and is idempotent', () => {
  const { sqlite, kain, supplier, cleanup } = fixture();
  try {
    clearPartyMergePorts();
    const target = createParty(sqlite, { name: 'PT Tekstil Baru', phone: '081200000101', type: 'supplier' }, TS).party;
    const receipt = createReceipt(
      sqlite,
      {
        supplierPartyId: supplier.id,
        locationId: DEFAULT_LOCATION_ID,
        reference: 'INV-1',
        receivedBy: 'owner-1',
        lines: [{ productId: kain.id, qty: 2, unitCost: 1000 }],
        idempotencyKey: 'rc-1',
      },
      TS,
    );
    assert.equal(receipt.ok, true);

    const first = withTx(sqlite, (tx) => warehousePartyMergePort.repoint(supplier.id, target.id, tx));
    assert.equal(first, 1);
    const second = withTx(sqlite, (tx) => warehousePartyMergePort.repoint(supplier.id, target.id, tx));
    assert.equal(second, 0);
    const row = sqlite.prepare('SELECT supplier_party_id FROM wh_stock_receipts').get() as { supplier_party_id: string };
    assert.equal(row.supplier_party_id, target.id);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('a guest is denied and the warehouse API guard returns 403', () => {
  assert.deepEqual(warehouseAccess('owner'), { ok: true, role: 'owner' });
  assert.deepEqual(warehouseAccess('staff'), { ok: true, role: 'staff' });
  const guest = warehouseAccess(null);
  assert.equal(guest.ok, false);
  if (!guest.ok) {
    assert.equal(guest.status, 403);
    assert.equal(guest.code, 'forbidden');
  }
});

test('the manifest ships the warehouse card and no other card', () => {
  const cards = dashboardCards([manifest], ['warehouse']);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].summary, manifest.dashboard?.summary);
});
