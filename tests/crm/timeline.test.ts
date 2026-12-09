import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConversationPort } from '@/core/ports/conversation';
import type { OrderPort, OrderSummary } from '@/core/ports/order';
import { ok } from '@/core/ports/result';
import { createParty } from '@/core/parties/parties';
import { logInteraction } from '@/modules/crm/interactions';
import { ensureProfile } from '@/modules/crm/profiles';
import { customerTimeline, spendAndCount } from '@/modules/crm/timeline';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CRM_DIR = join(import.meta.dirname, '../../drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
    ],
  });
  const partyId = createParty(handle.sqlite, { name: 'Budi', phone: '081234567890', type: 'customer' }, TS).party.id;
  ensureProfile(handle.sqlite, { partyId, actorUserId: 'owner-1' }, TS);
  return { ...handle, partyId };
}

function fakeOrders(rows: OrderSummary[]): OrderPort {
  return {
    async getStatus() {
      return ok({ status: 'paid', paid: true, fulfilled: false, total: 0, updatedAt: TS.toISOString() });
    },
    async listByParty() {
      return ok(rows);
    },
  };
}

function fakeConversations(): ConversationPort {
  return {
    async listByParty() {
      return ok([
        {
          conversationId: 'c1',
          channel: 'whatsapp',
          resolved: true,
          lastMessageAt: '2026-12-04T02:00:00.000Z',
          lastMessagePreview: 'Terima kasih',
        },
      ]);
    },
    async transcriptLink() {
      return ok({ url: 'https://example.test/c1' });
    },
  };
}

test('orders, conversations, and interactions merge newest first', async () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    for (const [index, occurredAt] of [
      '2026-12-01T02:00:00.000Z',
      '2026-12-06T02:00:00.000Z',
    ].entries()) {
      logInteraction(
        sqlite,
        {
          partyId,
          channel: 'email',
          direction: 'outbound',
          summary: `Email ${index}`,
          sourceModule: 'manual',
          sourceId: `m-${index}`,
          actorUserId: 'owner-1',
          occurredAt,
        },
        TS,
      );
    }

    const timeline = await customerTimeline(sqlite, partyId, {
      orders: fakeOrders([
        { orderId: 'o1', status: 'paid', total: 500_000, createdAt: '2026-12-02T02:00:00.000Z' },
      ]),
      conversations: fakeConversations(),
    });
    assert.equal(timeline.ok, true, timeline.ok ? '' : timeline.message);
    if (!timeline.ok) return;
    assert.deepEqual(
      timeline.data.map((entry) => [entry.kind, entry.at]),
      [
        ['interaction', '2026-12-06T02:00:00.000Z'],
        ['conversation', '2026-12-04T02:00:00.000Z'],
        ['order', '2026-12-02T02:00:00.000Z'],
        ['interaction', '2026-12-01T02:00:00.000Z'],
      ],
    );
    const order = timeline.data.find((entry) => entry.kind === 'order');
    assert.equal(order?.kind === 'order' && order.paid, true);
  } finally {
    cleanup();
  }
});

test('absent Sales and Chatbot simply omit their entries', async () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    logInteraction(
      sqlite,
      {
        partyId,
        channel: 'phone',
        direction: 'inbound',
        summary: 'Telepon',
        sourceModule: 'manual',
        sourceId: 'm-1',
        actorUserId: 'owner-1',
      },
      TS,
    );
    const onlyLocal = await customerTimeline(sqlite, partyId);
    assert.equal(onlyLocal.ok, true);
    if (onlyLocal.ok) {
      assert.deepEqual(
        onlyLocal.data.map((entry) => entry.kind),
        ['interaction'],
      );
    }

    const withOrders = await customerTimeline(sqlite, partyId, {
      orders: fakeOrders([{ orderId: 'o1', status: 'fulfilled', total: 100, createdAt: '2026-12-02T00:00:00.000Z' }]),
    });
    assert.equal(withOrders.ok, true);
    if (withOrders.ok) assert.deepEqual(withOrders.data.map((entry) => entry.kind), ['interaction', 'order']);

    const missing = await customerTimeline(sqlite, 'nope');
    assert.equal(missing.ok, false);
  } finally {
    cleanup();
  }
});

test('spend is the paid total and the count is on demand', async () => {
  const { partyId, cleanup } = fixture();
  try {
    const summary = await spendAndCount(
      partyId,
      fakeOrders([
        { orderId: 'o1', status: 'paid', total: 500_000, createdAt: '2026-11-01T00:00:00.000Z' },
        { orderId: 'o2', status: 'fulfilled', total: 250_000, createdAt: '2026-11-02T00:00:00.000Z' },
        { orderId: 'o3', status: 'draft', total: 900_000, createdAt: '2026-12-01T00:00:00.000Z' },
        { orderId: 'o4', status: 'cancelled', total: 400_000, createdAt: '2026-12-02T00:00:00.000Z' },
      ]),
    );
    assert.equal(summary.ok, true);
    if (!summary.ok) return;
    assert.equal(summary.data.spendIdr, 750_000);
    assert.equal(summary.data.orderCount, 4);
    assert.equal(summary.data.paidOrderCount, 2);
  } finally {
    cleanup();
  }
});
