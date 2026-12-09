import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { runDueJobs } from '@/core/jobs/jobs';
import { addonGate } from '@/core/license/guard';
import { hasAddon, setLicenseState } from '@/core/license/license';
import { recordInboundMessage } from '@/core/messaging/messaging';
import type { MessagingPort } from '@/core/ports/messaging';
import { fail, ok } from '@/core/ports/result';
import { createParty } from '@/core/parties/parties';
import {
  broadcastById,
  broadcastRecipients,
  createBroadcast,
  createBroadcastHandler,
  runBroadcast,
} from '@/modules/crm/broadcast';
import { ensureProfile } from '@/modules/crm/profiles';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CRM_DIR = join(import.meta.dirname, '../../drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['crm'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['CM-10']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
    ],
    addons,
  });
  const first = createParty(handle.sqlite, { name: 'Budi', phone: '081200001001', type: 'customer', tags: ['promo'] }, TS).party;
  const second = createParty(handle.sqlite, { name: 'Sari', phone: '081200001002', type: 'customer' }, TS).party;
  const optOut = createParty(handle.sqlite, { name: 'Joko', phone: '081200001003', type: 'customer' }, TS).party;
  for (const party of [first, second, optOut]) {
    ensureProfile(handle.sqlite, { partyId: party.id, actorUserId: 'owner-1' }, TS);
  }
  handle.sqlite.prepare("UPDATE core_parties SET do_not_contact = 1 WHERE id = ?").run(optOut.id);
  return { ...handle, first, second, optOut };
}

function messaging(failFor: string[] = []) {
  const calls: Array<{ kind: 'text' | 'template'; to: string; template?: string }> = [];
  const port: MessagingPort = {
    sendText(input) {
      calls.push({ kind: 'text', to: input.to });
      return ok({ messageId: `m-text-${input.to}` });
    },
    sendTemplate(input) {
      calls.push({ kind: 'template', to: input.to, template: input.template });
      if (failFor.includes(input.to)) return fail('unavailable', 'provider is down');
      return ok({ messageId: `m-tpl-${input.to}` });
    },
    sendMedia() {
      return fail('unavailable', 'not used');
    },
    async status() {
      return fail('unavailable', 'not used');
    },
  };
  return { calls, port };
}

function tables(sqlite: ReturnType<typeof fixture>['sqlite']): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  ).map((row) => row.name);
}

test('off: no tables, no service, no job', () => {
  license([]);
  const { sqlite, cleanup } = fixture([]);
  try {
    assert.equal(tables(sqlite).includes('crm_broadcasts'), false);
    assert.equal(tables(sqlite).includes('crm_broadcast_recipients'), false);
    assert.equal(hasAddon('CM-10'), false);
    assert.equal(addonGate(hasAddon('CM-10')).ok, false);
    const result = createBroadcast(
      sqlite,
      { name: 'Promo', template: 'promo_akhir_tahun', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM core_jobs WHERE kind = 'broadcast.send'").get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('on: do-not-contact is excluded and templates go outside the window', () => {
  license(['CM-10']);
  const { sqlite, cleanup } = fixture();
  try {
    const created = createBroadcast(
      sqlite,
      { name: 'Promo', template: 'promo_akhir_tahun', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;
    assert.equal(created.data.broadcast.total, 2);
    assert.deepEqual(
      created.data.recipients.map((row) => row.phone).sort(),
      ['+6281200001001', '+6281200001002'],
    );
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_jobs WHERE kind = 'broadcast.send'").get() as { n: number }).n,
      1,
    );

    const fake = messaging();
    const ran = runBroadcast(sqlite, { messaging: fake.port }, created.data.broadcast.id, TS);
    assert.equal(ran.ok, true, ran.ok ? '' : ran.message);
    if (!ran.ok) return;
    assert.equal(ran.data.sent, 2);
    assert.equal(ran.data.failed, 0);
    assert.equal(ran.data.broadcast.status, 'done');
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls.every((call) => call.kind === 'template'), true);
    assert.equal(fake.calls.every((call) => call.template === 'promo_akhir_tahun'), true);
    assert.deepEqual(
      broadcastRecipients(sqlite, created.data.broadcast.id).map((row) => row.status),
      ['sent', 'sent'],
    );
  } finally {
    cleanup();
  }
});

test('inside the window the recipient gets a text, not a template', () => {
  license(['CM-10']);
  const { sqlite, first, cleanup } = fixture();
  try {
    withTx(sqlite, (tx) =>
      recordInboundMessage(tx, { to: first.phone as string, body: 'Halo', providerMessageId: 'wamid.b1', at: TS }),
    );
    const created = createBroadcast(
      sqlite,
      { name: 'Promo', template: 'promo_akhir_tahun', filter: { tag: 'promo' }, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const fake = messaging();
    const ran = runBroadcast(sqlite, { messaging: fake.port }, created.data.broadcast.id, TS);
    assert.equal(ran.ok, true);
    if (!ran.ok) return;
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(fake.calls[0], { kind: 'text', to: first.phone });
    assert.equal(broadcastRecipients(sqlite, created.data.broadcast.id)[0].status, 'sent');
  } finally {
    cleanup();
  }
});

test('a failed recipient is recorded and does not stop the batch', () => {
  license(['CM-10']);
  const { sqlite, second, cleanup } = fixture();
  try {
    const created = createBroadcast(
      sqlite,
      { name: 'Promo', template: 'promo_akhir_tahun', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const fake = messaging([second.phone as string]);
    const ran = runBroadcast(sqlite, { messaging: fake.port }, created.data.broadcast.id, TS);
    assert.equal(ran.ok, true);
    if (!ran.ok) return;
    assert.equal(ran.data.sent, 1);
    assert.equal(ran.data.failed, 1);
    const rows = broadcastRecipients(sqlite, created.data.broadcast.id);
    const failed = rows.find((row) => row.status === 'failed');
    assert.equal(failed?.phone, second.phone);
    assert.match(failed?.reason ?? '', /provider is down/);
    assert.equal(rows.filter((row) => row.status === 'sent').length, 1);
    assert.equal(broadcastById(sqlite, created.data.broadcast.id)?.failed_count, 1);
  } finally {
    cleanup();
  }
});

test('the one-shot job sends the batch through the handler', () => {
  license(['CM-10']);
  const { sqlite, cleanup } = fixture();
  try {
    const created = createBroadcast(
      sqlite,
      { name: 'Promo', template: 'promo_akhir_tahun', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const fake = messaging();
    const report = runDueJobs(sqlite, {
      now: TS,
      handlers: { 'crm:broadcast.send': createBroadcastHandler(sqlite, { messaging: fake.port }) },
    });
    assert.equal(report.ran, 1);
    assert.equal(report.failed, 0);
    assert.equal(broadcastById(sqlite, created.data.broadcast.id)?.status, 'done');
    const job = sqlite.prepare("SELECT status FROM core_jobs WHERE kind = 'broadcast.send'").get() as { status: string };
    assert.equal(job.status, 'done');
    assert.equal(fake.calls.length, 2);
  } finally {
    cleanup();
  }
});
