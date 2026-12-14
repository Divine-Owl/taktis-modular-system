import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMessagingPort } from '@/core/messaging/messaging';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { mergeParties } from '@/core/parties/merge';
import { createParty } from '@/core/parties/parties';
import { createPartyPort } from '@/core/parties/ports';
import { answerQuestion } from '@/modules/chatbot/answers';
import { conversationById, ingestInbound, registerChannel } from '@/modules/chatbot/channel';
import { createFaq } from '@/modules/chatbot/faq';
import { inboxCounts, requestHandoff, resolveInbound } from '@/modules/chatbot/handoff';
import { manifest } from '@/modules/chatbot/manifest';
import { chatbotPartyMergePort } from '@/modules/chatbot/merge';
import { CAPACITY, consumeToken, isBlocked } from '@/modules/chatbot/ratelimit';
import { conversationMessages, setConversationStatus } from '@/modules/chatbot/threads';
import { sendReply } from '@/modules/chatbot/window';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const CHATBOT_DIR = join(ROOT, 'drizzle/chatbot');
const CRM_DIR = join(ROOT, 'drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');
const ACCOUNT = '1029384756';
const HANDLE = '6281234567890';

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
  let clock = TS;
  return {
    ...handle,
    parties: createPartyPort(handle.sqlite),
    messaging: createMessagingPort(handle.sqlite, { now: () => clock }),
    setNow: (d: Date) => { clock = d; },
  };
}

function message(id: string, text: string, handle = HANDLE) {
  return {
    accountRef: ACCOUNT,
    providerMessageId: id,
    fromHandle: handle,
    customerName: 'Budi',
    text,
    occurredAt: TS.toISOString(),
  };
}

async function thread(sqlite: ReturnType<typeof fixture>['sqlite'], parties: ReturnType<typeof fixture>['parties']) {
  const result = await ingestInbound(sqlite, message('wamid.1', 'Halo'), parties, TS);
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) throw new Error('ingest failed');
  return result.data.conversationId as string;
}

function count(sqlite: ReturnType<typeof fixture>['sqlite'], table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

test('a duplicate provider message stores one message and one party', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const first = await ingestInbound(sqlite, message('wamid.dup', 'Halo'), parties, TS);
    const second = await ingestInbound(sqlite, message('wamid.dup', 'Halo'), parties, TS);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.data.status, 'stored');
    assert.equal(second.data.status, 'duplicate');
    assert.equal(second.data.messageId, first.data.messageId);
    assert.equal(count(sqlite, 'bot_messages'), 1);
    assert.equal(count(sqlite, 'bot_conversations'), 1);
    assert.equal(count(sqlite, 'core_parties'), 1);
  } finally {
    cleanup();
  }
});

test('free-form replies stop exactly at the 24-hour boundary', async () => {
  const { sqlite, parties, messaging, setNow, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties);
    setNow(new Date('2026-12-10T23:59:59.000Z'));
    const inside = sendReply(
      sqlite,
      { conversationId, body: 'Halo juga', actorUserId: 'staff-1', idempotencyKey: 'r-1' },
      messaging,
      new Date('2026-12-10T23:59:59.000Z'),
    );
    assert.equal(inside.ok, true, inside.ok ? '' : inside.message);

    setNow(new Date('2026-12-11T00:00:00.000Z'));
    const outside = sendReply(
      sqlite,
      { conversationId, body: 'Halo lagi', actorUserId: 'staff-1', idempotencyKey: 'r-2' },
      messaging,
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(outside.ok, false);
    if (outside.ok) return;
    assert.match(outside.message ?? '', /24-hour window closed/);
    assert.match(outside.message ?? '', /approved template/);

    const template = sendReply(
      sqlite,
      { conversationId, template: 'order_update', actorUserId: 'staff-1', idempotencyKey: 't-1' },
      messaging,
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(template.ok, true, template.ok ? '' : template.message);
  } finally {
    cleanup();
  }
});

test('an unmatched question hands off once and counts the candidate', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties);
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });
    const input = {
      conversationId,
      question: 'apakah bisa custom warna?',
      actorUserId: 'owner-1',
      notifications,
    };
    const first = await resolveInbound(sqlite, input, {}, TS);
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.data.status, 'handoff');
    assert.equal(sent.length, 1);

    const second = await resolveInbound(sqlite, input, {}, TS);
    assert.equal(second.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'chatbot.handoff.requested'").get() as {
        n: number;
      }).n,
      1,
    );
    assert.equal(conversationById(sqlite, conversationId)?.status, 'needs_human');
    assert.equal(count(sqlite, 'bot_unknown_questions'), 1);
    assert.equal(inboxCounts(sqlite, TS).needsHuman, 1);
  } finally {
    cleanup();
  }
});

test('a known FAQ answers without a handoff', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties);
    createFaq(sqlite, { questionPattern: 'jam buka', answerText: 'Buka 09.00', actorUserId: 'owner-1' }, TS);
    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS });
    const resolved = await resolveInbound(
      sqlite,
      { conversationId, question: 'jam buka?', actorUserId: 'owner-1', notifications },
      {},
      TS,
    );
    assert.equal(resolved.ok, true);
    if (resolved.ok) {
      assert.equal(resolved.data.status, 'faq');
      assert.equal(resolved.data.answer, 'Buka 09.00');
    }
    assert.equal(sent.length, 0);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'bot');
  } finally {
    cleanup();
  }
});

test('degraded modules answer unavailable instead of guessing', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties);
    const order = await answerQuestion(sqlite, 'status pesanan?', { partyId: conversationId }, {});
    assert.equal(order.ok, true);
    if (order.ok) {
      assert.equal(order.data.available, false);
      assert.match(order.data.answer, /Sales belum terpasang/);
    }
    const stock = await answerQuestion(sqlite, 'stok kursi?', {}, {});
    assert.equal(stock.ok, true);
    if (stock.ok) {
      assert.equal(stock.data.available, false);
      assert.match(stock.data.answer, /Warehouse belum terpasang/);
    }
  } finally {
    cleanup();
  }
});

test('the rate limit blocks after abuse and stays blocked', async () => {
  const handle = fixture();
  try {
    const conversationId = await thread(handle.sqlite, handle.parties);
    for (let index = 0; index < CAPACITY; index += 1) {
      const decision = consumeToken(handle.sqlite, conversationId, TS);
      assert.equal(decision.ok, true);
      if (decision.ok) assert.equal(decision.data.allowed, true);
    }
    for (let index = 0; index < 3; index += 1) {
      consumeToken(handle.sqlite, conversationId, TS);
    }
    assert.equal(isBlocked(handle.sqlite, conversationId, TS), true);
    const blocked = consumeToken(handle.sqlite, conversationId, TS);
    assert.equal(blocked.ok, true);
    if (blocked.ok) assert.equal(blocked.data.reason, 'blocked');
  } finally {
    handle.cleanup();
  }
});

test('a Core merge repoints conversations to the winner', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const from = createParty(sqlite, { name: 'Budi Lama', phone: '081234567890', type: 'customer' }, TS).party.id;
    const to = createParty(sqlite, { name: 'Budi', phone: '+6281234567890', type: 'customer' }, TS).party.id;
    const first = await ingestInbound(sqlite, message('wamid.1', 'Halo'), parties, TS);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    const conversationId = first.data.conversationId as string;
    assert.equal(conversationById(sqlite, conversationId)?.party_id, from);

    clearPartyMergePorts();
    registerPartyMergePort('chatbot', chatbotPartyMergePort);
    const merged = mergeParties(sqlite, { fromId: from, toId: to, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(merged.merged, true);
    assert.equal(conversationById(sqlite, conversationId)?.party_id, to);
    assert.equal(count(sqlite, 'bot_conversations'), 1);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('a resolved thread reopens in place and no duplicate thread is created', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties);
    assert.equal(setConversationStatus(sqlite, { conversationId, status: 'resolved', actorUserId: 'staff-1' }, TS).ok, true);
    const again = await ingestInbound(sqlite, message('wamid.2', 'Halo lagi'), parties, TS);
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.data.conversationId, conversationId);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'bot');
    assert.equal(count(sqlite, 'bot_conversations'), 1);
    assert.equal(conversationMessages(sqlite, conversationId).length, 2);
  } finally {
    cleanup();
  }
});

test('the base surface stays inside what the manifest declares', () => {
  assert.deepEqual(manifest.permissions.map((permission) => permission.key), ['chatbot.reply']);
  assert.deepEqual(manifest.eventsProduced, ['chatbot.handoff.requested', 'chatbot.conversation.resolved']);
  assert.equal(manifest.portsProvided.includes('ConversationPort'), true);
  assert.equal(manifest.portsProvided.includes('PartyMergePort'), true);
  assert.equal(existsSync(join(ROOT, 'src/app/api/webhooks/whatsapp/route.ts')), false);
  assert.equal(existsSync(join(ROOT, 'src/modules/chatbot/ai.ts')), false);
  assert.equal(
    Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies ?? {}).some(
      (name) => name.includes('whatsapp') || name.includes('meta'),
    ),
    false,
  );
});
