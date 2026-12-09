import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { mergeParties } from '@/core/parties/merge';
import { createParty } from '@/core/parties/parties';
import { logInteraction } from '@/modules/crm/interactions';
import {
  crmPartyMergePort,
  duplicatePhoneCandidates,
  mergeCandidateById,
  normalizedPhone,
  pendingCandidates,
  requestMerge,
} from '@/modules/crm/merge';
import { moveStage } from '@/modules/crm/pipeline';
import { ensureProfile, profileByParty } from '@/modules/crm/profiles';
import { createTask, partyTasks } from '@/modules/crm/tasks';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CRM_DIR = join(import.meta.dirname, '../../drizzle/crm');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture(withSales = false) {
  const roots = [
    { module: 'core', dir: CORE_DIR },
    { module: 'crm', dir: CRM_DIR },
  ];
  if (withSales) roots.push({ module: 'sales', dir: SALES_DIR });
  const handle = createTestDb({ roots });
  const parties = {
    a: createParty(handle.sqlite, { name: 'Budi Lama', phone: '081234567890', type: 'customer' }, TS).party.id,
    b: createParty(handle.sqlite, { name: 'Budi', phone: '+6281234567890', type: 'customer' }, TS).party.id,
    c: createParty(handle.sqlite, { name: 'Sari', phone: '081298765432', type: 'customer' }, TS).party.id,
  };
  return { ...handle, parties };
}

test('the same normalized phone is the duplicate signal', () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    assert.equal(normalizedPhone('0812-3456-7890'), '+6281234567890');
    assert.equal(normalizedPhone('bukan nomor'), null);

    const forA = duplicatePhoneCandidates(sqlite, parties.a);
    assert.equal(forA.length, 1);
    assert.equal(forA[0].otherPartyId, parties.b);
    assert.equal(forA[0].normalizedPhone, '+6281234567890');

    assert.deepEqual(duplicatePhoneCandidates(sqlite, parties.c), []);
    assert.deepEqual(duplicatePhoneCandidates(sqlite, 'nope'), []);

    sqlite.prepare('UPDATE core_parties SET merged_into_id = ? WHERE id = ?').run(parties.b, parties.a);
    assert.deepEqual(duplicatePhoneCandidates(sqlite, parties.a), []);
  } finally {
    cleanup();
  }
});

test('a merge request writes one candidate row and validates its parties', () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    const first = requestMerge(sqlite, { partyAId: parties.a, partyBId: parties.b, actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.created, true);
    assert.equal(first.data.candidate.status, 'pending');
    assert.equal(first.data.candidate.normalized_phone, '+6281234567890');

    const again = requestMerge(sqlite, { partyAId: parties.b, partyBId: parties.a, actorUserId: 'staff-1' }, TS);
    assert.equal(again.ok, true);
    if (again.ok) {
      assert.equal(again.data.created, false);
      assert.equal(again.data.candidate.id, first.data.candidate.id);
    }
    assert.equal(pendingCandidates(sqlite).length, 1);
    assert.ok(mergeCandidateById(sqlite, first.data.candidate.id));

    const self = requestMerge(sqlite, { partyAId: parties.a, partyBId: parties.a, actorUserId: 'owner-1' }, TS);
    assert.equal(self.ok, false);
    const different = requestMerge(sqlite, { partyAId: parties.a, partyBId: parties.c, actorUserId: 'owner-1' }, TS);
    assert.equal(different.ok, false);
    if (!different.ok) assert.match(different.message ?? '', /normalized phone/);
    const missing = requestMerge(sqlite, { partyAId: parties.a, partyBId: 'nope', actorUserId: 'owner-1' }, TS);
    assert.equal(missing.ok, false);
  } finally {
    cleanup();
  }
});

test('Core merge repoints profiles, history, interactions, tasks, and candidates', () => {
  const { sqlite, parties, cleanup } = fixture();
  try {
    ensureProfile(sqlite, { partyId: parties.a, stage: 'lead', actorUserId: 'owner-1' }, TS);
    ensureProfile(sqlite, { partyId: parties.b, stage: 'lead', actorUserId: 'owner-1' }, TS);
    moveStage(sqlite, { partyId: parties.a, to: 'contacted', reason: 'lama', actorUserId: 'owner-1' }, TS);
    moveStage(sqlite, { partyId: parties.b, to: 'customer', reason: 'baru', actorUserId: 'owner-1' }, TS);
    logInteraction(
      sqlite,
      {
        partyId: parties.a,
        channel: 'whatsapp',
        direction: 'inbound',
        summary: 'Halo',
        sourceModule: 'manual',
        sourceId: 'm-1',
        actorUserId: 'owner-1',
      },
      TS,
    );
    createTask(
      sqlite,
      { partyId: parties.a, title: 'Follow up', dueAt: '2026-12-20T02:00:00.000Z', assigneeUserId: 'owner-1', actorUserId: 'owner-1' },
      TS,
    );
    requestMerge(sqlite, { partyAId: parties.a, partyBId: parties.b, actorUserId: 'owner-1' }, TS);

    clearPartyMergePorts();
    registerPartyMergePort('crm', crmPartyMergePort);
    const merged = mergeParties(sqlite, { fromId: parties.a, toId: parties.b, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(merged.merged, true);
    assert.ok(merged.candidatesMerged > 0);

    const winner = profileByParty(sqlite, parties.b);
    assert.ok(winner);
    assert.equal(winner?.stage, 'customer');
    assert.equal(profileByParty(sqlite, parties.a), null);
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM crm_stage_moves WHERE party_id = ?').get(parties.b) as { n: number }).n,
      2,
    );
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM crm_interactions WHERE party_id = ?').get(parties.b) as { n: number }).n,
      1,
    );
    assert.equal(partyTasks(sqlite, parties.b).length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM crm_merge_candidates WHERE status = 'pending'").get() as { n: number }).n,
      0,
    );

    // A second merge call is a no-op.
    const again = mergeParties(sqlite, { fromId: parties.a, toId: parties.b, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(again.merged, false);
    clearPartyMergePorts();
  } finally {
    cleanup();
  }
});

test('a merge with Sales present leaves core CRM scoped to its own tables', () => {
  const { sqlite, parties, cleanup } = fixture(true);
  try {
    ensureProfile(sqlite, { partyId: parties.a, actorUserId: 'owner-1' }, TS);
    requestMerge(sqlite, { partyAId: parties.a, partyBId: parties.b, actorUserId: 'owner-1' }, TS);
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n,
      0,
    );
    clearPartyMergePorts();
    registerPartyMergePort('crm', crmPartyMergePort);
    mergeParties(sqlite, { fromId: parties.a, toId: parties.b, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM sales_orders').get() as { n: number }).n,
      0,
    );
    clearPartyMergePorts();
  } finally {
    cleanup();
  }
});
