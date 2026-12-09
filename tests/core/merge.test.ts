import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type Database from 'better-sqlite3';
import { mergeParties } from '@/core/parties/merge';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { createParty, findPartyById } from '@/core/parties/parties';
import type { PartyMergePort } from '@/core/ports/party-merge';
import type { Tx } from '@/core/ports/tx';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  handle.sqlite
    .prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('business', 'Toko Uji', TS.toISOString(), TS.toISOString());
  handle.sqlite.exec('CREATE TABLE probe (module TEXT NOT NULL, party_id TEXT NOT NULL)');
  return handle;
}

function probePort(moduleId: string, seen: string[], fail = false): PartyMergePort {
  return {
    repoint(fromPartyId, toPartyId, tx: Tx) {
      if (fail) throw new Error(`${moduleId} failed`);
      tx.sqlite.prepare('INSERT INTO probe (module, party_id) VALUES (?, ?)').run(moduleId, toPartyId);
      seen.push(`${moduleId}:${fromPartyId}->${toPartyId}`);
      return 1;
    },
  };
}

function parties(sqlite: Database.Database) {
  const from = createParty(sqlite, { name: 'Siti Lama', phone: '081200000001' }, TS);
  const to = createParty(sqlite, { name: 'Siti Baru', phone: '081200000002' }, TS);
  return { fromId: from.party.id, toId: to.party.id };
}

test('two modules repoint inside one transaction and the loser keeps merged_into_id', () => {
  const handle = db();
  const { sqlite, cleanup } = handle;
  clearPartyMergePorts();
  try {
    const seen: string[] = [];
    registerPartyMergePort('warehouse', probePort('warehouse', seen));
    registerPartyMergePort('crm', probePort('crm', seen));
    const { fromId, toId } = parties(sqlite);

    const result = mergeParties(sqlite, { fromId, toId, actorUserId: 'user-1' }, { now: TS });
    assert.equal(result.merged, true);
    assert.equal(result.candidatesMerged, 2);

    const probes = sqlite.prepare('SELECT module, party_id FROM probe ORDER BY module').all() as Array<{
      module: string;
      party_id: string;
    }>;
    assert.deepEqual(probes, [
      { module: 'crm', party_id: toId },
      { module: 'warehouse', party_id: toId },
    ]);
    assert.equal(findPartyById(sqlite, fromId)?.merged_into_id, toId);
    assert.equal(findPartyById(sqlite, toId)?.merged_into_id, null);
    assert.deepEqual(seen, [`warehouse:${fromId}->${toId}`, `crm:${fromId}->${toId}`]);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('a failing module rolls back the earlier module and writes no log row', () => {
  const { sqlite, cleanup } = db();
  clearPartyMergePorts();
  try {
    registerPartyMergePort('warehouse', probePort('warehouse', []));
    registerPartyMergePort('crm', probePort('crm', [], true));
    const { fromId, toId } = parties(sqlite);

    assert.throws(() => mergeParties(sqlite, { fromId, toId, actorUserId: 'user-1' }), /crm failed/);
    const probes = sqlite.prepare('SELECT COUNT(*) AS n FROM probe').get() as { n: number };
    assert.equal(probes.n, 0);
    assert.equal(findPartyById(sqlite, fromId)?.merged_into_id, null);
    const merges = sqlite.prepare('SELECT COUNT(*) AS n FROM core_party_merges').get() as { n: number };
    assert.equal(merges.n, 0);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('running the same merge twice is a no-op and emits nothing the second time', () => {
  const { sqlite, cleanup } = db();
  clearPartyMergePorts();
  try {
    const seen: string[] = [];
    registerPartyMergePort('warehouse', probePort('warehouse', seen));
    const { fromId, toId } = parties(sqlite);
    const events: unknown[] = [];

    const first = mergeParties(sqlite, { fromId, toId, actorUserId: 'user-1' }, { now: TS, emit: (e) => events.push(e) });
    const second = mergeParties(sqlite, { fromId, toId, actorUserId: 'user-1' }, { now: TS, emit: (e) => events.push(e) });

    assert.equal(first.merged, true);
    assert.equal(second.merged, false);
    assert.equal(seen.length, 1);
    assert.equal(events.length, 1);
    const probes = sqlite.prepare('SELECT COUNT(*) AS n FROM probe').get() as { n: number };
    assert.equal(probes.n, 1);
    const log = sqlite.prepare('SELECT COUNT(*) AS n FROM core_party_merges').get() as { n: number };
    assert.equal(log.n, 1);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('the merge event carries both ids and is emitted after commit', () => {
  const { sqlite, cleanup } = db();
  clearPartyMergePorts();
  try {
    const { fromId, toId } = parties(sqlite);
    const events: Array<{ event: string; data: { fromPartyId: string; toPartyId: string; candidatesMerged: number } }> = [];
    let committedAtEmit: string | null = null;

    mergeParties(
      sqlite,
      { fromId, toId, actorUserId: 'user-1' },
      {
        now: TS,
        emit: (event) => {
          const row = sqlite.prepare('SELECT merged_into_id FROM core_parties WHERE id = ?').get(fromId) as {
            merged_into_id: string | null;
          };
          committedAtEmit = row.merged_into_id;
          events.push(event);
        },
      },
    );

    assert.equal(committedAtEmit, toId);
    assert.deepEqual(events, [
      { event: 'core.party.merged', data: { fromPartyId: fromId, toPartyId: toId, candidatesMerged: 0 } },
    ]);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('merging into a merged party and merging into itself are rejected', () => {
  const { sqlite, cleanup } = db();
  clearPartyMergePorts();
  try {
    const a = parties(sqlite);
    assert.throws(() => mergeParties(sqlite, { fromId: a.fromId, toId: a.fromId, actorUserId: 'u' }), /itself/);
    mergeParties(sqlite, { fromId: a.fromId, toId: a.toId, actorUserId: 'u' }, { now: TS });
    const c = createParty(sqlite, { name: 'Siti Ketiga' }, TS);
    mergeParties(sqlite, { fromId: a.toId, toId: c.party.id, actorUserId: 'u' }, { now: TS });
    assert.throws(
      () => mergeParties(sqlite, { fromId: c.party.id, toId: a.toId, actorUserId: 'u' }),
      /already merged/,
    );
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});
