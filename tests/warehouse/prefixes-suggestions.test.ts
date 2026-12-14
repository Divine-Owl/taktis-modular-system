import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProduct } from '@/core/catalog/catalog';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { BUSINESS_ID } from '@/core/db/schema/core';
import { withTx } from '@/core/db/tx';
import { hashPassword } from '@/core/auth/password';
import { createSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { outboxCount } from '@/core/outbox/outbox';
import { listAudit } from '@/core/audit/audit';
import { createParty } from '@/core/parties/parties';
import {
  bindSupplierPrefix,
  resolveSupplierPrefix,
  suggestProductNames,
} from '@/core/parties/prefixes';
import { POST as createPartyRoute } from '@/app/api/parties/route';
import { GET as resolvePrefixRoute } from '@/app/api/warehouse/prefixes/resolve/route';
import { GET as catalogSuggestionsRoute } from '@/app/api/catalog/suggestions/route';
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

test('POST /api/parties creates supplier and triggers owner alert only for staff', async () => {
  const { sqlite, staffCookie, ownerCookie, cleanup } = setupFixture();
  try {
    const staffRes = await createPartyRoute(
      new Request('http://localhost/api/parties', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: staffCookie },
        body: JSON.stringify({ name: 'PT Sumber Makmur', type: 'supplier', phone: '081234567890' }),
      }),
    );
    assert.equal(staffRes.status, 201);
    const staffBody = (await staffRes.json()) as { party: { id: string; type: string; name: string } };
    assert.equal(staffBody.party.type, 'supplier');
    assert.equal(staffBody.party.name, 'PT Sumber Makmur');
    assert.equal(outboxCount(sqlite, 'pending'), 1);
    assert.equal(listAudit(sqlite).length, 1);

    const ownerRes = await createPartyRoute(
      new Request('http://localhost/api/parties', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'CV Mitra Abadi', type: 'both' }),
      }),
    );
    assert.equal(ownerRes.status, 201);
    const ownerBody = (await ownerRes.json()) as { party: { type: string } };
    assert.equal(ownerBody.party.type, 'both');
    assert.equal(outboxCount(sqlite, 'pending'), 1);
    assert.equal(listAudit(sqlite).length, 2);
  } finally {
    cleanup();
  }
});

test('longest-prefix match wins and unknown prefix returns suggestedPrefix', async () => {
  const { sqlite, staffCookie, cleanup } = setupFixture();
  try {
    const supA = createParty(sqlite, { name: 'PT MTA Utama', type: 'supplier' }, TS).party;
    const supB = createParty(sqlite, { name: 'PT MTA Cabang', type: 'supplier' }, TS).party;

    withTx(sqlite, (tx) => {
      bindSupplierPrefix(tx, { prefix: 'mta-', partyId: supA.id, createdBy: 'owner-1' }, TS);
      bindSupplierPrefix(tx, { prefix: 'MTA-SUB-', partyId: supB.id, createdBy: 'owner-1' }, TS);
    });

    const subMatch = resolveSupplierPrefix(sqlite, 'mta-sub-9');
    assert.equal(subMatch.matched, true);
    if (subMatch.matched) {
      assert.equal(subMatch.prefix, 'MTA-SUB-');
      assert.equal(subMatch.supplier.id, supB.id);
    }

    const baseMatch = resolveSupplierPrefix(sqlite, 'MTA-1001');
    assert.equal(baseMatch.matched, true);
    if (baseMatch.matched) {
      assert.equal(baseMatch.prefix, 'MTA-');
      assert.equal(baseMatch.supplier.id, supA.id);
    }

    const unknown = resolveSupplierPrefix(sqlite, 'xyz-404');
    assert.deepEqual(unknown, { matched: false, suggestedPrefix: 'XYZ-' });

    const routeRes = await resolvePrefixRoute(
      new Request('http://localhost/api/warehouse/prefixes/resolve?sku=MTA-SUB-9', {
        headers: { cookie: staffCookie },
      }),
    );
    assert.equal(routeRes.status, 200);
    const routeBody = (await routeRes.json()) as { matched: boolean; prefix?: string; supplier?: { id: string } };
    assert.equal(routeBody.matched, true);
    assert.equal(routeBody.prefix, 'MTA-SUB-');
    assert.equal(routeBody.supplier?.id, supB.id);
  } finally {
    cleanup();
  }
});

test('fuzzy suggestions return word/phrase chips and flag near-duplicates', async () => {
  const { sqlite, staffCookie, cleanup } = setupFixture();
  try {
    const sup = createParty(sqlite, { name: 'PT Baut Jaya', type: 'supplier' }, TS).party;
    withTx(sqlite, (tx) => {
      bindSupplierPrefix(tx, { prefix: 'BJ-', partyId: sup.id, createdBy: 'owner-1' }, TS);
    });
    createProduct(sqlite, { sku: 'BJ-001', name: 'Baut Baja 10mm' }, TS);
    createProduct(sqlite, { sku: 'BJ-002', name: 'Baut Baja 12mm' }, TS);
    createProduct(sqlite, { sku: 'BJ-003', name: 'Mur Kuningan 10mm' }, TS);

    const res = suggestProductNames(sqlite, { q: 'Baut Baja 10 mm', supplierId: sup.id });
    assert.equal(res.chips.length > 0, true);
    assert.equal(res.chips.some((c) => c.toLowerCase().includes('baut')), true);
    assert.equal(res.nearDuplicates.length > 0, true);
    assert.equal(res.nearDuplicates[0].sku, 'BJ-001');

    const routeRes = await catalogSuggestionsRoute(
      new Request(`http://localhost/api/catalog/suggestions?q=${encodeURIComponent('Baut Baja 10 mm')}&supplierId=${sup.id}`, {
        headers: { cookie: staffCookie },
      }),
    );
    assert.equal(routeRes.status, 200);
    const body = (await routeRes.json()) as {
      chips: string[];
      nearDuplicates: Array<{ sku: string; name: string; similarity: number }>;
    };
    assert.equal(body.nearDuplicates.some((d) => d.sku === 'BJ-001'), true);
  } finally {
    cleanup();
  }
});
