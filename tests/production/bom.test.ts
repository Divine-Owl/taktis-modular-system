import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { activeBom, bomHistory, bomLines, plannedQty, saveBom } from '@/modules/production/bom';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const PROD_DIR = join(import.meta.dirname, '../../drizzle/production');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'production', dir: PROD_DIR },
    ],
  });
  const kursi = createProduct(handle.sqlite, { sku: 'F-1', name: 'Kursi', priceIdr: 300000, hppIdr: 200000 }, TS);
  const kayu = createProduct(handle.sqlite, { sku: 'M-1', name: 'Kayu', priceIdr: 50000, hppIdr: 40000 }, TS);
  const cat = createProduct(handle.sqlite, { sku: 'M-2', name: 'Cat', priceIdr: 30000, hppIdr: 25000 }, TS);
  return { ...handle, kursi, kayu, cat };
}

test('a BOM stores normalized lines with qty and scrap', () => {
  const { sqlite, kursi, kayu, cat, cleanup } = fixture();
  try {
    const saved = saveBom(
      sqlite,
      {
        productId: kursi.id,
        yieldNote: '1 kursi per batch',
        lines: [
          { componentProductId: kayu.id, qty: 4, unit: 'batang' },
          { componentProductId: cat.id, qty: 0.5, scrapBp: 500, unit: 'liter' },
        ],
      },
      TS,
    );
    assert.equal(saved.ok, true, saved.ok ? '' : saved.message);
    if (!saved.ok) return;

    const bom = activeBom(sqlite, kursi.id);
    assert.equal(bom?.id, saved.data.bomId);
    assert.equal(bom?.yield_note, '1 kursi per batch');
    const lines = bomLines(sqlite, saved.data.bomId);
    assert.deepEqual(
      lines.map((line) => [line.component_product_id, line.qty, line.scrap_bp, line.unit]),
      [
        [kayu.id, 4, 0, 'batang'],
        [cat.id, 0.5, 500, 'liter'],
      ],
    );
    assert.deepEqual(
      sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'prod_bom_lines'").get(),
      { n: 1 },
    );
    const columns = sqlite.prepare('PRAGMA table_info(prod_boms)').all() as Array<{ name: string }>;
    assert.equal(columns.some((column) => /json/i.test(column.name)), false);
  } finally {
    cleanup();
  }
});

test('only one active BOM exists per product and saving replaces it', () => {
  const { sqlite, kursi, kayu, cat, cleanup } = fixture();
  try {
    const first = saveBom(sqlite, { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 4 }] }, TS);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const second = saveBom(
      sqlite,
      { productId: kursi.id, lines: [{ componentProductId: cat.id, qty: 1 }] },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(second.ok, true, second.ok ? '' : second.message);
    if (!second.ok) return;
    assert.equal(second.data.replacedBomId, first.data.bomId);

    assert.equal(activeBom(sqlite, kursi.id)?.id, second.data.bomId);
    const all = bomHistory(sqlite, kursi.id);
    assert.equal(all.length, 2);
    assert.equal(all.filter((bom) => bom.active === 1).length, 1);

    assert.throws(
      () =>
        sqlite
          .prepare('INSERT INTO prod_boms (id, product_id, active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
          .run('dup', kursi.id, TS.toISOString(), TS.toISOString()),
      /UNIQUE/,
    );
  } finally {
    cleanup();
  }
});

test('qty, scrap, unit, duplicates, and unknown products are validated', () => {
  const { sqlite, kursi, kayu, cleanup } = fixture();
  try {
    const cases: Array<[string, Parameters<typeof saveBom>[1]]> = [
      ['empty', { productId: kursi.id, lines: [] }],
      ['zero qty', { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 0 }] }],
      ['negative qty', { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: -1 }] }],
      ['scrap too big', { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 1, scrapBp: 10001 }] }],
      ['scrap fractional', { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 1, scrapBp: 1.5 }] }],
      ['blank unit', { productId: kursi.id, lines: [{ componentProductId: kayu.id, qty: 1, unit: '  ' }] }],
      ['self', { productId: kursi.id, lines: [{ componentProductId: kursi.id, qty: 1 }] }],
      [
        'duplicate',
        {
          productId: kursi.id,
          lines: [
            { componentProductId: kayu.id, qty: 1 },
            { componentProductId: kayu.id, qty: 2 },
          ],
        },
      ],
      ['unknown product', { productId: 'nope', lines: [{ componentProductId: kayu.id, qty: 1 }] }],
      ['unknown component', { productId: kursi.id, lines: [{ componentProductId: 'nope', qty: 1 }] }],
    ];
    for (const [label, input] of cases) {
      const result = saveBom(sqlite, input, TS);
      assert.equal(result.ok, false, label);
      if (!result.ok) assert.equal(result.reason, 'conflict', label);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM prod_boms').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('planned quantity applies target and scrap and rounds up to whole units', () => {
  assert.equal(plannedQty(2, 10, 0), 20);
  assert.equal(plannedQty(0.5, 3, 500), 2);
  assert.equal(plannedQty(1, 3, 1000), 4);
  assert.equal(plannedQty(1 / 3, 1, 0), 1);
  assert.equal(plannedQty(4, 10, 500), 42);
});
