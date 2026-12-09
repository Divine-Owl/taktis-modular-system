import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { OrderPort, OrderSummary } from '@/core/ports/order';
import { ok } from '@/core/ports/result';
import { createParty } from '@/core/parties/parties';
import { filterProfiles } from '@/modules/crm/filters';
import { moveStage } from '@/modules/crm/pipeline';
import { ensureProfile } from '@/modules/crm/profiles';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CRM_DIR = join(import.meta.dirname, '../../drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');

const ORDERS: Record<string, OrderSummary[]> = {
  budi: [
    { orderId: 'o1', status: 'paid', total: 500_000, createdAt: '2026-11-01T00:00:00.000Z' },
    { orderId: 'o2', status: 'draft', total: 900_000, createdAt: '2026-12-01T00:00:00.000Z' },
  ],
  sari: [
    { orderId: 'o3', status: 'fulfilled', total: 250_000, createdAt: '2026-12-05T00:00:00.000Z' },
  ],
  andi: [],
};

function fakeOrders(): OrderPort {
  return {
    async getStatus() {
      return ok({ status: 'paid', paid: true, fulfilled: false, total: 0, updatedAt: TS.toISOString() });
    },
    async listByParty(partyId: string) {
      return ok(ORDERS[partyId] ?? []);
    },
  };
}

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
    ],
  });
  const make = (key: string, name: string, tags: string[], stage: 'lead' | 'customer' | 'repeat'): string => {
    const partyId = createParty(handle.sqlite, { name, tags, type: 'customer' }, TS).party.id;
    // Orders are keyed by a stable slug in this fixture, so remember it on the party notes.
    handle.sqlite.prepare('UPDATE core_parties SET email = ? WHERE id = ?').run(`${key}@contoh.id`, partyId);
    ORDERS[partyId] = ORDERS[key] ?? [];
    ensureProfile(handle.sqlite, { partyId, source: key, actorUserId: 'owner-1' }, TS);
    if (stage !== 'lead') {
      moveStage(handle.sqlite, { partyId, to: stage, reason: 'fixture', actorUserId: 'owner-1' }, TS);
    }
    return partyId;
  };
  const budi = make('budi', 'Budi', ['jakarta', 'prospek'], 'customer');
  const sari = make('sari', 'Sari', ['bandung'], 'repeat');
  const andi = make('andi', 'Andi', ['jakarta'], 'lead');
  return { ...handle, budi, sari, andi };
}

test('stage and tag combine with AND and an unknown tag is empty', async () => {
  const { sqlite, budi, andi, cleanup } = fixture();
  try {
    const all = await filterProfiles(sqlite, {});
    assert.equal(all.ok, true);
    if (all.ok) assert.equal(all.data.length, 3);

    const lead = await filterProfiles(sqlite, { stage: 'lead' });
    assert.equal(lead.ok, true);
    if (lead.ok) assert.deepEqual(lead.data.map((profile) => profile.party_id), [andi]);

    const jakarta = await filterProfiles(sqlite, { tag: 'jakarta' });
    assert.equal(jakarta.ok, true);
    if (jakarta.ok) assert.deepEqual(jakarta.data.map((profile) => profile.party_id).sort(), [budi, andi].sort());

    const both = await filterProfiles(sqlite, { stage: 'customer', tag: 'jakarta' });
    assert.equal(both.ok, true);
    if (both.ok) assert.deepEqual(both.data.map((profile) => profile.party_id), [budi]);

    const none = await filterProfiles(sqlite, { stage: 'customer', tag: 'bandung' });
    assert.equal(none.ok, true);
    if (none.ok) assert.deepEqual(none.data, []);

    const unknown = await filterProfiles(sqlite, { tag: 'tidak-ada' });
    assert.equal(unknown.ok, true);
    if (unknown.ok) assert.deepEqual(unknown.data, []);

    const repeat = await filterProfiles(sqlite, { stage: 'repeat', tag: 'bandung', limit: 1 });
    assert.equal(repeat.ok, true);
    if (repeat.ok) assert.equal(repeat.data.length, 1);
  } finally {
    cleanup();
  }
});

test('order range and spend read Sales through the port and fail without it', async () => {
  const { sqlite, budi, sari, cleanup } = fixture();
  try {
    const missing = await filterProfiles(sqlite, { spendMin: 100_000 });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.reason, 'unavailable');

    const orders = fakeOrders();
    const spend = await filterProfiles(sqlite, { spendMin: 400_000 }, { orders });
    assert.equal(spend.ok, true, spend.ok ? '' : spend.message);
    if (spend.ok) assert.deepEqual(spend.data.map((profile) => profile.party_id), [budi]);

    const range = await filterProfiles(
      sqlite,
      { lastOrderFrom: '2026-12-01T00:00:00.000Z', lastOrderTo: '2026-12-31T00:00:00.000Z' },
      { orders },
    );
    assert.equal(range.ok, true);
    if (range.ok) assert.deepEqual(range.data.map((profile) => profile.party_id), [sari]);

    const draftOnly = await filterProfiles(
      sqlite,
      { lastOrderFrom: '2026-12-31T00:00:00.000Z' },
      { orders },
    );
    assert.equal(draftOnly.ok, true);
    if (draftOnly.ok) assert.deepEqual(draftOnly.data, []);

    const combined = await filterProfiles(sqlite, { spendMax: 300_000, tag: 'bandung' }, { orders });
    assert.equal(combined.ok, true);
    if (combined.ok) assert.deepEqual(combined.data.map((profile) => profile.party_id), [sari]);
  } finally {
    cleanup();
  }
});

test('a filter is fixed fields, never rule JSON', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const rule = await filterProfiles(sqlite, { rules: [{ field: 'stage', op: '=', value: 'lead' }] } as never);
    assert.equal(rule.ok, false);
    if (!rule.ok) assert.match(rule.message ?? '', /unknown filter field/);

    const badRange = await filterProfiles(
      sqlite,
      { lastOrderFrom: '2026-12-31T00:00:00.000Z', lastOrderTo: '2026-12-01T00:00:00.000Z' },
      { orders: fakeOrders() },
    );
    assert.equal(badRange.ok, false);

    const badSpend = await filterProfiles(sqlite, { spendMin: 500, spendMax: 100 }, { orders: fakeOrders() });
    assert.equal(badSpend.ok, false);

    const badDate = await filterProfiles(sqlite, { lastOrderFrom: 'kemarin' }, { orders: fakeOrders() });
    assert.equal(badDate.ok, false);
  } finally {
    cleanup();
  }
});
