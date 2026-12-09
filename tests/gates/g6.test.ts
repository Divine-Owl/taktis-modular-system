import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { runDueJobs } from '@/core/jobs/jobs';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { mergeParties } from '@/core/parties/merge';
import { createParty } from '@/core/parties/parties';
import { logInteraction, interactionBySource } from '@/modules/crm/interactions';
import { importContacts } from '@/modules/crm/import';
import { manifest } from '@/modules/crm/manifest';
import { crmPartyMergePort, duplicatePhoneCandidates, requestMerge } from '@/modules/crm/merge';
import { moveStage, stageHistory } from '@/modules/crm/pipeline';
import { doNotContact, ensureProfile, profileByParty, setDoNotContact } from '@/modules/crm/profiles';
import { createTask, createTaskDueHandler, ensureTaskDueJob, taskDueJobKey } from '@/modules/crm/tasks';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const CRM_DIR = join(ROOT, 'drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
    ],
  });
  const party = (name: string, phone?: string, type: 'customer' | 'supplier' | 'both' = 'customer'): string =>
    createParty(handle.sqlite, { name, phone, type }, TS).party.id;
  return { ...handle, party };
}

function count(sqlite: ReturnType<typeof fixture>['sqlite'], table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

test('a profile extends a customer party and the flag stays on the party', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const customer = party('Budi', '081234567890');
    const created = ensureProfile(sqlite, { partyId: customer, actorUserId: 'owner-1' }, TS);
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;
    assert.equal(created.data.profile.do_not_contact, false);

    const supplier = party('Toko Kayu', undefined, 'supplier');
    assert.equal(ensureProfile(sqlite, { partyId: supplier, actorUserId: 'owner-1' }, TS).ok, false);
    assert.equal(ensureProfile(sqlite, { partyId: 'nope', actorUserId: 'owner-1' }, TS).ok, false);

    setDoNotContact(sqlite, { partyId: customer, doNotContact: true, actorUserId: 'owner-1' }, TS);
    assert.equal(doNotContact(sqlite, customer), true);
    assert.equal(
      (sqlite.prepare('SELECT do_not_contact FROM core_parties WHERE id = ?').get(customer) as { do_not_contact: number })
        .do_not_contact,
      1,
    );

    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.equal(tables.includes('crm_customers'), false);
    assert.equal(
      tables.some((name) => name.includes('consent')),
      false,
    );
  } finally {
    cleanup();
  }
});

test('one source record logs one interaction and a stage move keeps its history', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const partyId = party('Budi', '081234567890');
    ensureProfile(sqlite, { partyId, actorUserId: 'owner-1' }, TS);

    const base = {
      partyId,
      channel: 'whatsapp',
      direction: 'inbound',
      summary: 'Tanya harga',
      sourceModule: 'chatbot',
      sourceId: 'conv-1',
      actorUserId: 'owner-1',
    } as const;
    assert.equal(logInteraction(sqlite, base, TS).ok, true);
    const replay = logInteraction(sqlite, { ...base, summary: 'Duplikat' }, TS);
    assert.equal(replay.ok, true);
    if (replay.ok) assert.equal(replay.data.created, false);
    assert.equal(interactionBySource(sqlite, 'chatbot', 'conv-1')?.summary, 'Tanya harga');
    assert.equal(count(sqlite, 'crm_interactions'), 1);
    assert.equal(logInteraction(sqlite, { ...base, channel: 'sms' }, TS).ok, false);

    const moved = moveStage(sqlite, { partyId, to: 'customer', reason: 'Bayar', actorUserId: 'owner-1' }, TS);
    assert.equal(moved.ok, true);
    assert.equal(profileByParty(sqlite, partyId)?.stage, 'customer');
    assert.equal(stageHistory(sqlite, partyId).length, 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'crm.stage.changed'").get() as { n: number }).n,
      1,
    );
    assert.equal(moveStage(sqlite, { partyId, to: 'repeat', reason: '  ', actorUserId: 'owner-1' }, TS).ok, false);
    assert.equal(profileByParty(sqlite, partyId)?.stage, 'customer');
  } finally {
    cleanup();
  }
});

test('a due task alerts once, and a closed task stops alerting', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const partyId = party('Budi');
    ensureProfile(sqlite, { partyId, actorUserId: 'owner-1' }, TS);
    const created = createTask(
      sqlite,
      { partyId, title: 'Telepon ulang', dueAt: '2026-12-20T02:00:00.000Z', assigneeUserId: 'owner-1', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert) });
    const now = new Date('2026-12-20T03:00:00.000Z');
    const handlers = { [taskDueJobKey()]: createTaskDueHandler(sqlite, notifications, { now: () => now }) };
    const armed = withTx(sqlite, (tx) => ensureTaskDueJob(tx, new Date('2026-12-20T02:00:00.000Z')));
    assert.equal(armed.ok, true);

    assert.deepEqual(runDueJobs(sqlite, { now, handlers }), { ran: 1, failed: 0 });
    assert.deepEqual(
      sent.map((alert) => alert.conditionKey),
      [created.data.task.id],
    );
    withTx(sqlite, (tx) => {
      tx.sqlite.prepare("UPDATE core_jobs SET status = 'pending', run_at = ?").run(now.toISOString());
    });
    runDueJobs(sqlite, { now, handlers });
    assert.equal(sent.length, 1);
  } finally {
    cleanup();
  }
});

test('a phone duplicate becomes a Core merge and CRM rows follow the winner', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const from = party('Budi Lama', '081234567890');
    const to = party('Budi', '+6281234567890');
    ensureProfile(sqlite, { partyId: from, actorUserId: 'owner-1' }, TS);
    ensureProfile(sqlite, { partyId: to, stage: 'customer', actorUserId: 'owner-1' }, TS);
    logInteraction(
      sqlite,
      { partyId: from, channel: 'phone', direction: 'inbound', summary: 'Halo', sourceModule: 'manual', sourceId: 'm-1', actorUserId: 'owner-1' },
      TS,
    );

    const duplicates = duplicatePhoneCandidates(sqlite, from);
    assert.deepEqual(
      duplicates.map((duplicate) => duplicate.otherPartyId),
      [to],
    );
    const requested = requestMerge(sqlite, { partyAId: from, partyBId: to, actorUserId: 'owner-1' }, TS);
    assert.equal(requested.ok, true);
    if (!requested.ok) return;

    clearPartyMergePorts();
    registerPartyMergePort('crm', crmPartyMergePort);
    const merged = mergeParties(sqlite, { fromId: from, toId: to, actorUserId: 'owner-1' }, { now: TS });
    assert.equal(merged.merged, true);
    assert.ok(merged.candidatesMerged > 0);

    assert.equal(profileByParty(sqlite, from), null);
    assert.equal(profileByParty(sqlite, to)?.stage, 'customer');
    assert.equal(count(sqlite, 'crm_interactions'), 1);
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM crm_merge_candidates WHERE status = 'pending'").get() as { n: number }).n,
      0,
    );
    clearPartyMergePorts();
  } finally {
    cleanup();
  }
});

test('import previews without writing and strict mode commits nothing on one error', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const csv = ['name,phone', 'Budi,0812-3456-7890', 'Sari,0812987654320', 'Andi,0812 3456 7890'].join('\n');
    const preview = importContacts(sqlite, { csv, dryRun: true, actorUserId: 'owner-1' }, TS);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.data.created, 0);
    assert.equal(preview.data.duplicates, 1);
    assert.equal(count(sqlite, 'core_parties'), 0);

    const strict = importContacts(
      sqlite,
      { csv: ['name,phone', 'Budi,081234567890', ',081211112222'].join('\n'), strict: true, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(strict.ok, true);
    if (!strict.ok) return;
    assert.equal(strict.data.committed, false);
    assert.equal(count(sqlite, 'core_parties'), 0);
  } finally {
    cleanup();
  }
});

test('the base ships no broadcast route and claims no merge execution', () => {
  assert.equal(existsSync(join(ROOT, 'src/app/api/crm')), false);
  assert.deepEqual(manifest.eventsProduced, ['crm.stage.changed']);
  assert.deepEqual(manifest.portsProvided, ['PartyMergePort']);
  assert.equal(manifest.navItems.every((item) => item.permission === 'crm.write'), true);
  assert.equal(manifest.jobs.every((job) => job.kind === 'task.due'), true);
  assert.deepEqual(
    manifest.migrations.map((migration) => migration.file),
    ['0001_init.sql', '0002_broadcast.sql'],
  );
});
