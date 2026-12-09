import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import {
  interactionById,
  interactionBySource,
  logInteraction,
  partyInteractions,
  partyInteractionsAscending,
} from '@/modules/crm/interactions';
import { ensureProfile } from '@/modules/crm/profiles';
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

test('the same source record logs once', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const input = {
      partyId,
      channel: 'whatsapp',
      direction: 'inbound',
      summary: 'Tanya harga',
      sourceModule: 'chatbot',
      sourceId: 'conv-1',
      actorUserId: 'owner-1',
    } as const;
    const first = logInteraction(sqlite, input, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.created, true);

    const second = logInteraction(sqlite, { ...input, summary: 'Duplikat' }, TS);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.created, false);
    assert.equal(second.data.interaction.id, first.data.interaction.id);
    assert.equal(second.data.interaction.summary, 'Tanya harga');
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM crm_interactions').get() as { n: number }).n, 1);

    assert.equal(interactionBySource(sqlite, 'chatbot', 'conv-1')?.id, first.data.interaction.id);
    assert.equal(interactionBySource(sqlite, 'chatbot', 'conv-2'), null);
    assert.equal(interactionById(sqlite, first.data.interaction.id)?.source_id, 'conv-1');

    assert.throws(
      () =>
        sqlite
          .prepare(
            `INSERT INTO crm_interactions
              (id, party_id, channel, direction, summary, source_module, source_id, actor_user_id, occurred_at, created_at)
             VALUES ('dup', ?, 'email', 'outbound', 'x', 'chatbot', 'conv-1', 'owner-1', ?, ?)`,
          )
          .run(partyId, TS.toISOString(), TS.toISOString()),
      /UNIQUE/,
    );
  } finally {
    cleanup();
  }
});

test('channel and direction are validated against the fixed lists', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const base = {
      partyId,
      channel: 'whatsapp',
      direction: 'inbound',
      summary: 'Halo',
      sourceModule: 'manual',
      sourceId: 'm-1',
      actorUserId: 'owner-1',
    } as const;
    const cases: Array<[string, Parameters<typeof logInteraction>[1]]> = [
      ['channel', { ...base, channel: 'sms' }],
      ['direction', { ...base, direction: 'sideways' }],
      ['summary', { ...base, summary: '   ' }],
      ['source module', { ...base, sourceModule: ' ' }],
      ['source id', { ...base, sourceId: '' }],
      ['time', { ...base, occurredAt: 'not-a-time' }],
      ['party', { ...base, partyId: 'nope' }],
    ];
    for (const [label, input] of cases) {
      const result = logInteraction(sqlite, input, TS);
      assert.equal(result.ok, false, label);
      if (!result.ok) assert.equal(result.reason, 'conflict', label);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM crm_interactions').get() as { n: number }).n, 0);

    const ok = logInteraction(sqlite, base, TS);
    assert.equal(ok.ok, true, ok.ok ? '' : ok.message);
  } finally {
    cleanup();
  }
});

test('the interaction list orders by time, newest first and oldest first', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const times = ['2026-12-03T02:00:00.000Z', '2026-12-01T02:00:00.000Z', '2026-12-05T02:00:00.000Z'];
    for (const [index, occurredAt] of times.entries()) {
      const result = logInteraction(
        sqlite,
        {
          partyId,
          channel: 'email',
          direction: 'outbound',
          summary: `Interaksi ${index}`,
          sourceModule: 'manual',
          sourceId: `m-${index}`,
          actorUserId: 'owner-1',
          occurredAt,
        },
        TS,
      );
      assert.equal(result.ok, true, result.ok ? '' : result.message);
    }
    assert.deepEqual(
      partyInteractions(sqlite, partyId).map((row) => row.occurred_at),
      ['2026-12-05T02:00:00.000Z', '2026-12-03T02:00:00.000Z', '2026-12-01T02:00:00.000Z'],
    );
    assert.deepEqual(
      partyInteractionsAscending(sqlite, partyId).map((row) => row.occurred_at),
      ['2026-12-01T02:00:00.000Z', '2026-12-03T02:00:00.000Z', '2026-12-05T02:00:00.000Z'],
    );
    assert.equal(partyInteractions(sqlite, partyId, 2).length, 2);
  } finally {
    cleanup();
  }
});
