import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct, findProductBySku } from '@/core/catalog/catalog';
import { exportParties, importParties } from '@/core/csv/parties';
import { parseCsv, toCsv } from '@/core/csv/csv';
import { createParty, findPartyByPhone, listParties, updateParty } from '@/core/parties/parties';
import { normalizePhone } from '@/core/parties/phone';
import { createCatalogPort, createPartyPort } from '@/core/parties/ports';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  handle.sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('business', 'Toko Uji', TS.toISOString(), TS.toISOString());
  return handle;
}

test('normalizePhone accepts the four written forms', () => {
  for (const raw of ['081234567890', '6281234567890', '+6281234567890', '0812-3456-7890', '0812 3456.7890']) {
    const result = normalizePhone(raw);
    assert.equal(result.ok, true, `${raw} should parse`);
    if (result.ok) assert.equal(result.value, '+6281234567890');
  }
});

test('normalizePhone rejects letters and short numbers', () => {
  assert.equal(normalizePhone('abc').ok, false);
  assert.equal(normalizePhone('0812').ok, false);
  assert.equal(normalizePhone('').ok, false);
  assert.equal(normalizePhone('12345678901234567890').ok, false);
});

test('a duplicate phone warns but does not block', () => {
  const { sqlite, cleanup } = db();
  try {
    const first = createParty(sqlite, { name: 'Siti', phone: '081234567890' }, TS);
    assert.equal(first.duplicatePhoneOf, null);
    const second = createParty(sqlite, { name: 'Siti lain', phone: '+6281234567890' }, TS);
    assert.equal(second.duplicatePhoneOf, first.party.id);
    const all = listParties(sqlite);
    assert.equal(all.length, 2);
  } finally {
    cleanup();
  }
});

test('a long Indonesian name round-trips through CSV export and import', () => {
  const { sqlite, cleanup } = db();
  try {
    const name = 'Muhammad Rizky Pratama Kusumawardhana, S.Pd.';
    createParty(sqlite, { name, phone: '081234567891', type: 'customer', tags: ['reseller', 'bandung'] }, TS);
    const bytes = exportParties(sqlite);
    assert.equal(bytes[0], 0xef);
    assert.equal(bytes[1], 0xbb);
    assert.equal(bytes[2], 0xbf);
    const text = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '');

    const other = db();
    try {
      const result = importParties(other.sqlite, text, TS);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.imported, 1);
      const imported = listParties(other.sqlite);
      assert.equal(imported[0].name, name);
      assert.equal(imported[0].phone, '+6281234567891');
      assert.deepEqual(JSON.parse(imported[0].tags), ['reseller', 'bandung']);
    } finally {
      other.cleanup();
    }
  } finally {
    cleanup();
  }
});

test('CSV parser handles BOM, CRLF, quotes, and an embedded comma', () => {
  const text = '\uFEFFname,note\r\n"Siti, S.Pd.","line1\nline2"\r\nBudi,"say ""hi"""\r\n';
  const parsed = parseCsv(text);
  assert.deepEqual(parsed.header, ['name', 'note']);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0][0], 'Siti, S.Pd.');
  assert.equal(parsed.rows[0][1], 'line1\nline2');
  assert.equal(parsed.rows[1][1], 'say "hi"');
  assert.equal(toCsv(['a', 'b'], [['x,y', 'z']]), 'a,b\r\n"x,y",z');
});

test('one bad row aborts the whole import', () => {
  const { sqlite, cleanup } = db();
  try {
    const csv = 'name,phone\nSiti,081234567890\nBudi,not-a-phone\n';
    const result = importParties(sqlite, csv, TS);
    assert.equal(result.ok, false);
    assert.equal(result.imported, 0);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].row, 3);
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM core_parties').get() as { n: number };
    assert.equal(count.n, 0);
  } finally {
    cleanup();
  }
});

test('the catalog port reads by id, sku, and a list', async () => {
  const { sqlite, cleanup } = db();
  try {
    const product = createProduct(sqlite, { sku: 'KAIN-01', name: 'Kain Batik', priceIdr: 150000, hppIdr: 90000 }, TS);
    assert.equal(findProductBySku(sqlite, 'KAIN-01')?.id, product.id);
    const port = createCatalogPort(sqlite);

    const byId = await port.get(product.id);
    assert.equal(byId.ok, true);
    if (byId.ok) assert.equal(byId.data.priceIdr, 150000);

    const bySku = await port.getBySku('KAIN-01');
    assert.equal(bySku.ok, true);

    const list = await port.listBySkus(['KAIN-01', 'MISSING']);
    assert.equal(list.ok, true);
    if (list.ok) assert.equal(list.data.length, 1);

    const missing = await port.get('nope');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, 'unavailable');
  } finally {
    cleanup();
  }
});

test('the party port resolves by phone and normalizes', async () => {
  const { sqlite, cleanup } = db();
  try {
    createParty(sqlite, { name: 'Siti', phone: '081234567890' }, TS);
    const port = createPartyPort(sqlite);

    const found = await port.resolve({ phone: '6281234567890' });
    assert.equal(found.ok, true);
    if (found.ok) assert.equal(found.data?.name, 'Siti');

    const none = await port.resolve({ phone: '081200000000' });
    assert.equal(none.ok, true);
    if (none.ok) assert.equal(none.data, null);

    assert.equal(port.normalizePhone('0812 3456 7890'), '+6281234567890');
    assert.equal(findPartyByPhone(sqlite, '+6281234567890')?.name, 'Siti');
  } finally {
    cleanup();
  }
});

test('updateParty rejects an invalid phone and keeps the old one', () => {
  const { sqlite, cleanup } = db();
  try {
    const created = createParty(sqlite, { name: 'Siti', phone: '081234567890' }, TS);
    assert.throws(() => updateParty(sqlite, created.party.id, { phone: 'nope' }, TS));
    const row = findPartyByPhone(sqlite, '081234567890');
    assert.equal(row?.id, created.party.id);
  } finally {
    cleanup();
  }
});
