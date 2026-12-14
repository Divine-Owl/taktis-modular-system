import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createMessagingPort } from '@/core/messaging/messaging';
import { createPartyPort } from '@/core/parties/ports';
import { conversationById, ingestInbound, registerChannel } from '@/modules/chatbot/channel';
import type { NormalizedInbound } from '@/core/webhooks/whatsapp';
import {
  conversationMessages,
  conversationView,
  listConversations,
  setConversationStatus,
} from '@/modules/chatbot/threads';
import { isWindowOpen, sendReply, windowEndsAt } from '@/modules/chatbot/window';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');
const ACCOUNT = '1029384756';
const HANDLE = '6281234567890';

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
  let clock = TS;
  return { ...handle, parties: createPartyPort(handle.sqlite), messaging: createMessagingPort(handle.sqlite, { now: () => clock }), setNow: (d: Date) => { clock = d; } };
}

function inbound(id: string, text: string, occurredAt = '2026-12-10T00:00:00.000Z'): NormalizedInbound {
  return {
    accountRef: ACCOUNT,
    providerMessageId: id,
    fromHandle: HANDLE,
    customerName: 'Budi',
    text,
    occurredAt,
  };
}

async function openThread(sqlite: ReturnType<typeof fixture>['sqlite'], parties: ReturnType<typeof fixture>['parties']) {
  const result = await ingestInbound(sqlite, inbound('wamid.1', 'Halo'), parties, TS);
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  if (!result.ok) throw new Error('ingest failed');
  return result.data.conversationId as string;
}

test('free-form works inside 24 hours and is blocked exactly at the boundary', async () => {
  const { sqlite, parties, messaging, setNow, cleanup } = fixture();
  try {
    const conversationId = await openThread(sqlite, parties);
    assert.equal(windowEndsAt('2026-12-10T00:00:00.000Z'), '2026-12-11T00:00:00.000Z');
    assert.equal(isWindowOpen(conversationById(sqlite, conversationId)!, new Date('2026-12-10T23:59:59.000Z')), true);
    assert.equal(isWindowOpen(conversationById(sqlite, conversationId)!, new Date('2026-12-11T00:00:00.000Z')), false);

    setNow(new Date('2026-12-10T23:00:00.000Z'));
    const inside = sendReply(
      sqlite,
      { conversationId, body: 'Halo juga', actorUserId: 'staff-1', idempotencyKey: 'reply-1' },
      messaging,
      new Date('2026-12-10T23:00:00.000Z'),
    );
    assert.equal(inside.ok, true, inside.ok ? '' : inside.message);
    if (!inside.ok) return;
    assert.equal(inside.data.freeForm, true);
    assert.equal(inside.data.message.direction, 'outbound');
    assert.equal(inside.data.message.status, 'queued');

    setNow(new Date('2026-12-11T00:00:00.000Z'));
    const closed = sendReply(
      sqlite,
      { conversationId, body: 'Halo lagi', actorUserId: 'staff-1', idempotencyKey: 'reply-2' },
      messaging,
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(closed.ok, false);
    if (!closed.ok) {
      assert.equal(closed.reason, 'conflict');
      assert.match(closed.message ?? '', /24-hour window closed/);
      assert.match(closed.message ?? '', /approved template/);
    }
    assert.equal(conversationMessages(sqlite, conversationId).length, 2);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_messages WHERE direction = 'out'").get() as { n: number }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('a template is allowed outside the window and recorded in the thread', async () => {
  const { sqlite, parties, messaging, setNow, cleanup } = fixture();
  try {
    const conversationId = await openThread(sqlite, parties);
    setNow(new Date('2026-12-15T00:00:00.000Z'));
    const sent = sendReply(
      sqlite,
      {
        conversationId,
        template: 'order_update',
        variables: { name: 'Budi' },
        actorUserId: 'staff-1',
        idempotencyKey: 'tpl-1',
      },
      messaging,
      new Date('2026-12-15T00:00:00.000Z'),
    );
    assert.equal(sent.ok, true, sent.ok ? '' : sent.message);
    if (!sent.ok) return;
    assert.equal(sent.data.freeForm, false);
    assert.equal(sent.data.message.source, 'template');
    assert.equal(sent.data.message.body, 'template:order_update');
    const core = sqlite.prepare("SELECT body FROM core_messages WHERE direction = 'out'").get() as { body: string };
    assert.match(core.body, /order_update/);
  } finally {
    cleanup();
  }
});

test('reopening a resolved thread keeps the row and returns it to bot', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await openThread(sqlite, parties);
    const resolved = setConversationStatus(
      sqlite,
      { conversationId, status: 'resolved', actorUserId: 'staff-1' },
      TS,
    );
    assert.equal(resolved.ok, true, resolved.ok ? '' : resolved.message);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'resolved');
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'chatbot.conversation.resolved'").get() as {
        n: number;
      }).n,
      1,
    );

    const reopened = await ingestInbound(sqlite, inbound('wamid.2', 'Halo lagi'), parties, TS);
    assert.equal(reopened.ok, true);
    if (!reopened.ok) return;
    assert.equal(reopened.data.conversationId, conversationId);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'bot');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_conversations').get() as { n: number }).n, 1);

    assert.equal(
      setConversationStatus(sqlite, { conversationId, status: 'resolved', actorUserId: 'staff-1' }, TS).ok,
      true,
    );
    assert.equal(
      setConversationStatus(sqlite, { conversationId, status: 'resolved', actorUserId: 'staff-1' }, TS).ok,
      false,
    );
    const unknown = setConversationStatus(
      sqlite,
      { conversationId, status: 'sleeping', actorUserId: 'staff-1' },
      TS,
    );
    assert.equal(unknown.ok, false);
  } finally {
    cleanup();
  }
});

test('threads list newest first with a preview and can filter by status', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await openThread(sqlite, parties);
    await ingestInbound(
      sqlite,
      {
        ...inbound('wamid.2', 'Pesan kedua', '2026-12-10T03:00:00.000Z'),
        fromHandle: '6281299999999',
        customerName: 'Sari',
      },
      parties,
      TS,
    );
    const all = listConversations(sqlite);
    assert.equal(all.length, 2);
    assert.equal(all[0].customer_handle, '6281299999999');
    assert.equal(all[0].last_message_preview, 'Pesan kedua');
    assert.equal(conversationView(sqlite, conversationId)?.party_name, 'Budi');
    assert.equal(conversationView(sqlite, conversationId)?.message_count, 1);
    assert.equal(listConversations(sqlite, { status: 'needs_human' }).length, 0);
    assert.equal(listConversations(sqlite, { status: 'bot' }).length, 2);
  } finally {
    cleanup();
  }
});
