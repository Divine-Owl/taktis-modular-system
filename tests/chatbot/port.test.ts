import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODULE_MANIFESTS } from '@/core/manifest/registry.generated';
import { createParty } from '@/core/parties/parties';
import { createPartyPort } from '@/core/parties/ports';
import { createNullAdapters } from '@/core/ports/null-adapters';
import { dashboardCards } from '@/core/dashboard/cards';
import { ingestInbound, registerChannel } from '@/modules/chatbot/channel';
import { inboxCounts } from '@/modules/chatbot/handoff';
import { manifest } from '@/modules/chatbot/manifest';
import { createConversationPort } from '@/modules/chatbot/ports/conversation';
import { setConversationStatus } from '@/modules/chatbot/threads';
import { createTestDb } from '../helpers/db';
import { customerTimeline } from '@/modules/crm/timeline';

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
  return { ...handle, parties: createPartyPort(handle.sqlite) };
}

async function seedConversation(sqlite: ReturnType<typeof fixture>['sqlite'], parties: ReturnType<typeof fixture>['parties']) {
  const first = await ingestInbound(
    sqlite,
    {
      accountRef: ACCOUNT,
      providerMessageId: 'wamid.1',
      fromHandle: HANDLE,
      customerName: 'Budi',
      text: 'Halo, pesanan saya kapan?',
      occurredAt: TS.toISOString(),
    },
    parties,
    TS,
  );
  assert.equal(first.ok, true, first.ok ? '' : first.message);
  if (!first.ok) throw new Error('ingest failed');
  return { conversationId: first.data.conversationId as string, partyId: first.data.partyId as string };
}

test('the conversation port returns the transcript link and last message', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const { conversationId, partyId } = await seedConversation(sqlite, parties);
    const port = createConversationPort(sqlite);

    const listed = await port.listByParty(partyId, 10);
    assert.equal(listed.ok, true, listed.ok ? '' : listed.message);
    if (!listed.ok) return;
    assert.equal(listed.data.length, 1);
    assert.equal(listed.data[0].conversationId, conversationId);
    assert.equal(listed.data[0].channel, 'whatsapp');
    assert.equal(listed.data[0].resolved, false);
    assert.equal(listed.data[0].lastMessagePreview, 'Halo, pesanan saya kapan?');
    assert.equal(listed.data[0].lastMessageAt, TS.toISOString());

    const link = await port.transcriptLink(conversationId);
    assert.equal(link.ok, true);
    if (link.ok) assert.equal(link.data.url, `/chatbot/${conversationId}`);
    assert.equal((await port.transcriptLink('missing')).ok, false);
  } finally {
    cleanup();
  }
});

test('resolving a thread marks it resolved and the port reports it', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const { conversationId, partyId } = await seedConversation(sqlite, parties);
    setConversationStatus(sqlite, { conversationId, status: 'resolved', actorUserId: 'staff-1' }, TS);
    const port = createConversationPort(sqlite);
    const listed = await port.listByParty(partyId, 10);
    assert.equal(listed.ok, true);
    if (!listed.ok) return;
    assert.equal(listed.data[0].resolved, true);
  } finally {
    cleanup();
  }
});

test('an absent chatbot returns unavailable to the CRM timeline', async () => {
  const { sqlite, cleanup } = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: join(import.meta.dirname, '../../drizzle/crm') },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  try {
    const party = createParty(sqlite, { name: 'Budi', phone: HANDLE, type: 'customer' }, TS).party;
    const timeline = await customerTimeline(sqlite, party.id, {
      conversations: createNullAdapters().conversation,
    });
    assert.equal(timeline.ok, false);
    if (timeline.ok) return;
    assert.equal(timeline.reason, 'unavailable');
    assert.match(timeline.message ?? '', /chatbot is not installed/);

    const without = await customerTimeline(sqlite, party.id, {});
    assert.equal(without.ok, true);
  } finally {
    cleanup();
  }
});

test('the inbox header counts match the stored threads', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const { conversationId } = await seedConversation(sqlite, parties);
    await ingestInbound(
      sqlite,
      {
        accountRef: ACCOUNT,
        providerMessageId: 'wamid.2',
        fromHandle: '6281299999999',
        customerName: 'Sari',
        text: 'Halo',
        occurredAt: '2026-12-10T01:00:00.000Z',
      },
      parties,
      TS,
    );
    setConversationStatus(sqlite, { conversationId, status: 'resolved', actorUserId: 'staff-1' }, TS);
    assert.deepEqual(inboxCounts(sqlite, TS), {
      open: 1,
      needsHuman: 0,
      resolvedToday: 1,
      handoffRate: 0,
    });
  } finally {
    cleanup();
  }
});

test('the chatbot manifest declares its surface and lands in the generated registry', async () => {
  assert.equal(manifest.id, 'chatbot');
  assert.deepEqual(manifest.requires, [{ id: 'core', range: '^0.1' }]);
  assert.deepEqual(
    manifest.permissions.map((permission) => permission.key),
    ['chatbot.reply'],
  );
  assert.deepEqual(
    manifest.navItems.map((item) => item.key),
    ['chatbot.inbox'],
  );
  assert.deepEqual(manifest.jobs, []);
  assert.deepEqual(manifest.eventsProduced, ['chatbot.handoff.requested', 'chatbot.conversation.resolved']);
  assert.equal(manifest.portsProvided.includes('ConversationPort'), true);
  assert.equal(manifest.portsProvided.includes('PartyMergePort'), true);
  assert.deepEqual(
    manifest.migrations.map((migration) => migration.file),
    ['0001_init.sql', '0002_ratelimit.sql', '0003_llm.sql', '0004_message_core_link.sql'],
  );

  const registered = MODULE_MANIFESTS.find((entry) => entry.id === 'chatbot');
  assert.ok(registered);
  assert.equal(registered?.dashboard?.label, 'Chatbot');

  const { sqlite, cleanup } = fixture();
  try {
    const cards = dashboardCards(MODULE_MANIFESTS, ['chatbot'], sqlite);
    const card = cards.find((entry) => entry.moduleId === 'chatbot');
    assert.ok(card);
    assert.equal(card?.href, '/chatbot');
    assert.equal(card?.summary, '0 terbuka · 0 butuh manusia');
  } finally {
    cleanup();
  }
});
