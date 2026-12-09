import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { createPartyPort } from '@/core/parties/ports';
import type { NormalizedInbound } from '@/core/webhooks/whatsapp';
import { ingestInbound, registerChannel } from '@/modules/chatbot/channel';
import { matchFaq } from '@/modules/chatbot/faq';
import { inboxCounts, requestHandoff, resolveInbound } from '@/modules/chatbot/handoff';
import { setConversationStatus } from '@/modules/chatbot/threads';
import { convertUnknownToFaq, dismissUnknown, listUnknown, recordUnknown } from '@/modules/chatbot/unknown';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');
const ACCOUNT = '1029384756';

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
  return {
    ...handle,
    parties: createPartyPort(handle.sqlite),
    notifications: createNotificationPort(handle.sqlite, { deliver: () => {}, now: () => TS }),
  };
}

function inbound(id: string, handle: string): NormalizedInbound {
  return {
    accountRef: ACCOUNT,
    providerMessageId: id,
    fromHandle: handle,
    customerName: null,
    text: 'Halo',
    occurredAt: TS.toISOString(),
  };
}

async function thread(
  sqlite: ReturnType<typeof fixture>['sqlite'],
  parties: ReturnType<typeof fixture>['parties'],
  id: string,
  handle: string,
): Promise<string> {
  const result = await ingestInbound(sqlite, inbound(id, handle), parties, TS);
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) throw new Error('ingest failed');
  return result.data.conversationId as string;
}

test('an unmatched question goes to handoff, one alert, one event, and a counted candidate', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.1', '6281234567890');
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, {
      deliver: (alert) => sent.push(alert),
      now: () => TS,
    });

    const first = await resolveInbound(
      sqlite,
      { conversationId, question: 'apakah bisa custom warna?', actorUserId: 'owner-1', notifications },
      {},
      TS,
    );
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.status, 'handoff');
    assert.match(first.data.answer, /belum bisa dijawab otomatis/);
    assert.deepEqual(
      sent.map((alert) => [alert.condition, alert.conditionKey]),
      [['handoff', conversationId]],
    );

    const second = await resolveInbound(
      sqlite,
      { conversationId, question: 'apakah bisa custom warna?', actorUserId: 'owner-1', notifications },
      {},
      TS,
    );
    assert.equal(second.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'chatbot.handoff.requested'").get() as {
        n: number;
      }).n,
      1,
    );
    const open = listUnknown(sqlite, { status: 'open' });
    assert.equal(open.length, 1);
    assert.equal(open[0].count, 2);
    assert.equal(
      (sqlite.prepare("SELECT status FROM bot_conversations WHERE id = ?").get(conversationId) as { status: string })
        .status,
      'needs_human',
    );
  } finally {
    cleanup();
  }
});

test('a FAQ answer or a data answer does not open a handoff', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.1', '6281234567890');
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });

    const { createFaq } = await import('@/modules/chatbot/faq');
    createFaq(sqlite, { questionPattern: 'jam buka', answerText: 'Buka 09.00', actorUserId: 'owner-1' }, TS);
    const faq = await resolveInbound(
      sqlite,
      { conversationId, question: 'jam buka?', actorUserId: 'owner-1', notifications },
      {},
      TS,
    );
    assert.equal(faq.ok, true);
    if (faq.ok) {
      assert.equal(faq.data.status, 'faq');
      assert.equal(faq.data.answer, 'Buka 09.00');
      assert.match(faq.data.source, /^FAQ /);
    }
    assert.equal(sent.length, 0);
    assert.equal(
      (sqlite.prepare("SELECT status FROM bot_conversations WHERE id = ?").get(conversationId) as { status: string })
        .status,
      'bot',
    );
  } finally {
    cleanup();
  }
});

test('a candidate converts to a FAQ in one step and then matches', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const candidate = recordUnknown(sqlite, { question: 'bisa kirim luar kota?' }, TS);
    assert.equal(candidate.ok, true);
    if (!candidate.ok) return;
    assert.equal(candidate.data.unknown.status, 'open');

    const converted = convertUnknownToFaq(
      sqlite,
      { unknownId: candidate.data.unknown.id, answerText: 'Bisa, silakan chat admin.', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(converted.ok, true, converted.ok ? '' : converted.message);
    if (!converted.ok) return;
    assert.equal(converted.data.unknown.status, 'converted');
    assert.equal(converted.data.unknown.faq_id, converted.data.faqId);
    assert.equal(matchFaq(sqlite, 'bisa kirim luar kota?')?.faq.id, converted.data.faqId);
    assert.equal(listUnknown(sqlite, { status: 'open' }).length, 0);

    const again = convertUnknownToFaq(
      sqlite,
      { unknownId: candidate.data.unknown.id, answerText: 'x', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(again.ok, false);
  } finally {
    cleanup();
  }
});

test('dismissing a candidate keeps it out of the open list', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const candidate = recordUnknown(sqlite, { question: 'ada diskon?' }, TS);
    assert.equal(candidate.ok, true);
    if (!candidate.ok) return;
    assert.equal(
      dismissUnknown(sqlite, { unknownId: candidate.data.unknown.id, actorUserId: 'owner-1' }, TS).ok,
      true,
    );
    assert.equal(listUnknown(sqlite, { status: 'open' }).length, 0);
    assert.equal(
      dismissUnknown(sqlite, { unknownId: candidate.data.unknown.id, actorUserId: 'owner-1' }, TS).ok,
      false,
    );
  } finally {
    cleanup();
  }
});

test('inbox counts match the queries and there is no SLA column', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const resolved = await thread(sqlite, parties, 'wamid.1', '628111111111');
    const waiting = await thread(sqlite, parties, 'wamid.2', '628122222222');
    await thread(sqlite, parties, 'wamid.3', '628133333333');
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });
    setConversationStatus(sqlite, { conversationId: resolved, status: 'resolved', actorUserId: 'owner-1' }, TS);
    await requestHandoff(
      sqlite,
      { conversationId: waiting, question: 'halo?', actorUserId: 'owner-1', notifications },
      TS,
    );

    const counts = inboxCounts(sqlite, TS);
    assert.deepEqual(counts, { open: 2, needsHuman: 1, resolvedToday: 1, handoffRate: 33 });
    assert.equal(counts.open, (sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status <> 'resolved'").get() as { n: number }).n);
    assert.equal(
      counts.needsHuman,
      (sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status = 'needs_human'").get() as { n: number }).n,
    );

    const tables = (
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'bot_%'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    for (const table of tables) {
      const columns = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);
      assert.equal(
        columns.some((column) => column.includes('sla')),
        false,
        table,
      );
    }
  } finally {
    cleanup();
  }
});

test('a manual handoff on a waiting thread does not alert again', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.1', '6281234567890');
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });
    const first = await requestHandoff(
      sqlite,
      { conversationId, question: 'halo', actorUserId: 'owner-1', notifications },
      TS,
    );
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.data.transitioned, true);
    assert.equal(first.data.alerted, true);

    const second = await requestHandoff(
      sqlite,
      { conversationId, question: 'halo', actorUserId: 'staff-1', notifications },
      TS,
    );
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.transitioned, false);
    assert.equal(second.data.alerted, false);
    assert.equal(sent.length, 1);
  } finally {
    cleanup();
  }
});
