import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { createPartyPort } from '@/core/parties/ports';
import type { AiPort } from '@/core/ports/ai';
import type { OrderPort } from '@/core/ports/order';
import { fail, ok } from '@/core/ports/result';
import type { NormalizedInbound } from '@/core/webhooks/whatsapp';
import { setLicenseState } from '@/core/license/license';
import { conversationById, ingestInbound, registerChannel } from '@/modules/chatbot/channel';
import { createFaq } from '@/modules/chatbot/faq';
import { resolveWithLlm, llmRunCount } from '@/modules/chatbot/llm';
import { listUnknown } from '@/modules/chatbot/unknown';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');
const ACCOUNT = '1029384756';

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['chatbot'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['CB-09']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
    addons,
  });
  registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: ACCOUNT }, TS);
  return {
    ...handle,
    parties: createPartyPort(handle.sqlite),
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

function ai(reply: string | (() => string)): AiPort & { calls: number; prompts: string[] } {
  const value = {
    calls: 0,
    prompts: [] as string[],
    async complete(input: { prompt: string }) {
      value.calls += 1;
      value.prompts.push(input.prompt);
      const text = typeof reply === 'function' ? reply() : reply;
      return ok({ text, tokensIn: 10, tokensOut: 20 });
    },
  };
  return value as AiPort & { calls: number; prompts: string[] };
}

function notifications(sqlite: ReturnType<typeof fixture>['sqlite']): {
  port: ReturnType<typeof createNotificationPort>;
  sent: Alert[];
} {
  const sent: Alert[] = [];
  return {
    sent,
    port: createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert), now: () => TS }),
  };
}

test('off: no LLM table and the rules path answers without touching the model', async () => {
  license([]);
  const { sqlite, parties, cleanup } = fixture([]);
  try {
    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.equal(tables.includes('bot_llm_runs'), false);

    createFaq(sqlite, { questionPattern: 'jam buka', answerText: 'Buka 08.00-17.00.', actorUserId: 'owner-1' }, TS);
    const conversationId = await thread(sqlite, parties, 'wamid.off', '6281111111111');
    const fake = ai(() => {
      throw new Error('model must not be called without the add-on');
    });
    const notices = notifications(sqlite);
    const result = await resolveWithLlm(
      sqlite,
      { ai: fake, notifications: notices.port, enabled: true },
      { conversationId, question: 'jam buka', actorUserId: 'owner-1' },
      {},
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.status, 'faq');
    assert.equal(result.data.answer, 'Buka 08.00-17.00.');
    assert.equal(fake.calls, 0);
    assert.equal(llmRunCount(sqlite), 0);
  } finally {
    cleanup();
  }
});

test('disabled gateway means rules only, then handoff for an unmatched question', async () => {
  license(['CB-09']);
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.disabled', '6281111111112');
    const fake = ai(() => {
      throw new Error('model must not be called while disabled');
    });
    const notices = notifications(sqlite);
    const result = await resolveWithLlm(
      sqlite,
      { ai: fake, notifications: notices.port, enabled: false },
      { conversationId, question: 'apakah bisa custom warna', actorUserId: 'owner-1' },
      {},
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'handoff');
    assert.equal(fake.calls, 0);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'needs_human');
    assert.equal(listUnknown(sqlite).length, 1);
    assert.equal(notices.sent.length, 1);
    assert.equal(llmRunCount(sqlite), 0);
  } finally {
    cleanup();
  }
});

test('order facts come only from the OrderPort, never from the model', async () => {
  license(['CB-09']);
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.order', '6281111111113');
    const fake = ai(() => JSON.stringify({ answer: 'Pesanan sudah dikirim besok pagi.', confidence: 0.99 }));
    const notices = notifications(sqlite);
    const orders: OrderPort = {
      async getStatus() {
        return fail('unavailable', 'not used');
      },
      async listByParty() {
        return ok([{ orderId: 'o-9', status: 'confirmed', total: 90000, createdAt: TS.toISOString() }]);
      },
    };

    const result = await resolveWithLlm(
      sqlite,
      { ai: fake, notifications: notices.port, enabled: true },
      { conversationId, question: 'bagaimana status pesanan saya', actorUserId: 'owner-1' },
      { orders },
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'answer');
    assert.match(result.data.answer, /o-9/);
    assert.match(result.data.answer, /confirmed/);
    assert.equal(result.data.answer.includes('dikirim besok pagi'), false);
    assert.equal(fake.calls, 0);
  } finally {
    cleanup();
  }
});

test('a low-confidence model answer falls back to handoff and is logged once', async () => {
  license(['CB-09']);
  const { sqlite, parties, cleanup } = fixture();
  try {
    const conversationId = await thread(sqlite, parties, 'wamid.low', '6281111111114');
    const fake = ai(() => JSON.stringify({ answer: 'Mungkin bisa custom.', confidence: 0.2 }));
    const notices = notifications(sqlite);
    const result = await resolveWithLlm(
      sqlite,
      { ai: fake, notifications: notices.port, enabled: true },
      { conversationId, question: 'apakah bisa custom warna', actorUserId: 'owner-1' },
      {},
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'handoff');
    assert.equal(result.data.confidence, 0);
    assert.equal(fake.calls, 1);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'needs_human');
    assert.equal(notices.sent.length, 1);
    assert.equal(listUnknown(sqlite).length, 1);
    assert.equal(llmRunCount(sqlite, conversationId), 1);
    const run = sqlite.prepare('SELECT mode, confidence, source FROM bot_llm_runs').get() as {
      mode: string;
      confidence: number;
      source: string;
    };
    assert.equal(run.mode, 'handoff');
    assert.equal(run.source, 'llm:low_confidence');
  } finally {
    cleanup();
  }
});

test('a confident answer is used and the prompt carries context without table access', async () => {
  license(['CB-09']);
  const { sqlite, parties, cleanup } = fixture();
  try {
    createFaq(
      sqlite,
      { questionPattern: 'cara perawatan kain', answerText: 'Cuci dengan air dingin.', actorUserId: 'owner-1' },
      TS,
    );
    const conversationId = await thread(sqlite, parties, 'wamid.high', '6281111111115');
    const fake = ai(() => '```json\n{"answer":"Cuci dengan air dingin, jangan diperas.","confidence":0.88}\n```');
    const notices = notifications(sqlite);
    const result = await resolveWithLlm(
      sqlite,
      { ai: fake, notifications: notices.port, enabled: true },
      { conversationId, question: 'bagaimana cara mencuci produk ini', actorUserId: 'owner-1' },
      {},
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'llm');
    assert.equal(result.data.answer, 'Cuci dengan air dingin, jangan diperas.');
    assert.equal(result.data.confidence, 0.88);
    assert.equal(conversationById(sqlite, conversationId)?.status, 'bot');
    assert.equal(llmRunCount(sqlite, conversationId), 1);

    const run = sqlite.prepare('SELECT mode, source FROM bot_llm_runs').get() as { mode: string; source: string };
    assert.deepEqual(run, { mode: 'answer', source: 'llm:faq_context' });
    assert.equal(fake.prompts.length, 1);
    assert.match(fake.prompts[0], /Cuci dengan air dingin/);
    assert.equal(/bot_|SELECT|core_|FROM\s/i.test(fake.prompts[0]), false, 'the prompt must not expose tables or SQL');
  } finally {
    cleanup();
  }
});
