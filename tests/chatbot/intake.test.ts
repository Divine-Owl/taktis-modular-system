import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPartyPort } from '@/core/parties/ports';
import { createParty } from '@/core/parties/parties';
import { normalizeWhatsAppInbound, verifyWhatsAppSignature, verifyWebhookToken } from '@/core/webhooks/whatsapp';
import { channelByAccount, ingestInbound, listChannels, registerChannel } from '@/modules/chatbot/channel';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');
const SECRET = 'test-app-secret';
const ACCOUNT = '1029384756';

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  const channel = registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
  assert.equal(channel.ok, true, channel.ok ? '' : channel.message);
  return { ...handle, parties: createPartyPort(handle.sqlite) };
}

function payload(input: { id: string; from: string; text: string; name?: string }): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '628111111111', phone_number_id: ACCOUNT },
              contacts: [{ profile: { name: input.name ?? 'Budi' }, wa_id: input.from }],
              messages: [
                {
                  from: input.from,
                  id: input.id,
                  timestamp: '1765332000',
                  type: 'text',
                  text: { body: input.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

test('a duplicate provider message id stores one message and one conversation', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const normalized = normalizeWhatsAppInbound(payload({ id: 'wamid.1', from: '6281234567890', text: 'Halo' }));
    assert.equal(normalized.error, undefined);
    assert.equal(normalized.messages.length, 1);
    const message = normalized.messages[0];
    assert.equal(message.accountRef, ACCOUNT);
    assert.equal(message.text, 'Halo');
    assert.equal(message.occurredAt, new Date(1765332000 * 1000).toISOString());

    const first = await ingestInbound(sqlite, message, parties, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.status, 'stored');
    assert.ok(first.data.partyId);

    const second = await ingestInbound(sqlite, message, parties, TS);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.status, 'duplicate');
    assert.equal(second.data.messageId, first.data.messageId);

    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_messages').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_conversations').get() as { n: number }).n, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_parties').get() as { n: number }).n, 1);
    const created = sqlite.prepare('SELECT * FROM core_parties').get() as { phone: string; type: string };
    assert.equal(created.phone, '+6281234567890');
    assert.equal(created.type, 'customer');
  } finally {
    cleanup();
  }
});

test('a known phone reuses the party and a second message joins the thread', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const existing = createParty(sqlite, { name: 'Budi', phone: '081234567890', type: 'customer' }, TS).party;
    const first = normalizeWhatsAppInbound(payload({ id: 'wamid.1', from: '6281234567890', text: 'Halo' })).messages[0];
    const stored = await ingestInbound(sqlite, first, parties, TS);
    assert.equal(stored.ok, true);
    if (!stored.ok) return;
    assert.equal(stored.data.partyId, existing.id);

    const second = normalizeWhatsAppInbound(payload({ id: 'wamid.2', from: '6281234567890', text: 'Masih ada?' }))
      .messages[0];
    const again = await ingestInbound(sqlite, second, parties, TS);
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.data.conversationId, stored.data.conversationId);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_messages').get() as { n: number }).n, 2);
  } finally {
    cleanup();
  }
});

test('signature verification rejects a missing, wrong, or truncated header', () => {
  const body = JSON.stringify({ hello: 'world' });
  const good = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
  assert.equal(verifyWhatsAppSignature(body, good, SECRET), true);
  assert.equal(verifyWhatsAppSignature(body, null, SECRET), false);
  assert.equal(verifyWhatsAppSignature(body, good, 'other-secret'), false);
  assert.equal(verifyWhatsAppSignature(body, good.slice(0, -2), SECRET), false);
  assert.equal(verifyWhatsAppSignature(body, 'sha1=abc', SECRET), false);
  assert.equal(verifyWhatsAppSignature(body, good, ''), false);

  assert.equal(verifyWebhookToken('subscribe', 'token', 'token'), true);
  assert.equal(verifyWebhookToken('subscribe', 'nope', 'token'), false);
  assert.equal(verifyWebhookToken('unsubscribe', 'token', 'token'), false);
  assert.equal(verifyWebhookToken('subscribe', 'token', ''), false);
});

test('an unknown channel account is ignored with a logged error', async () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const message = normalizeWhatsAppInbound({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '999' },
                messages: [{ from: '6281234567890', id: 'wamid.9', timestamp: '1765332000', type: 'text', text: { body: 'Halo' } }],
              },
            },
          ],
        },
      ],
    }).messages[0];

    const logged: string[] = [];
    const original = console.error;
    console.error = (line: string) => logged.push(line);
    try {
      const result = await ingestInbound(sqlite, message, parties, TS);
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.data.status, 'ignored');
        assert.match(result.data.reason ?? '', /unknown channel/);
      }
    } finally {
      console.error = original;
    }
    assert.equal(logged.length, 1);
    assert.match(logged[0], /unknown whatsapp account 999/);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_messages').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('a non-text or malformed message is skipped, and a bad envelope is refused', () => {
  const skipped = normalizeWhatsAppInbound({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: ACCOUNT },
              messages: [
                { from: '6281', id: 'wamid.1', timestamp: '1765332000', type: 'image', image: { id: 'i1' } },
                { from: '6281', id: 'wamid.2', timestamp: 'not-a-time', type: 'text', text: { body: 'Halo' } },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(skipped.messages.length, 0);
  assert.equal(skipped.skipped, 2);

  assert.equal(normalizeWhatsAppInbound({ object: 'page' }).error, 'unexpected whatsapp object');
  assert.equal(normalizeWhatsAppInbound('nope').error, 'payload is not an object');
});

test('a channel registers once per account', () => {
  const { sqlite, cleanup } = fixture();
  try {
    assert.equal(listChannels(sqlite).length, 1);
    const again = registerChannel(sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
    assert.equal(again.ok, true);
    if (again.ok) assert.equal(again.data.created, false);
    assert.equal(listChannels(sqlite).length, 1);
    assert.equal(channelByAccount(sqlite, ACCOUNT)?.status, 'active');
    assert.equal(channelByAccount(sqlite, 'nope'), null);

    const blank = registerChannel(sqlite, { channel: 'whatsapp', accountRef: '  ' }, TS);
    assert.equal(blank.ok, false);
  } finally {
    cleanup();
  }
});
