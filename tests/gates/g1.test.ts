import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { createUser, login } from '@/core/auth/login';
import { deleteSession, findSession } from '@/core/auth/sessions';
import { withTx } from '@/core/db/tx';
import { healthReport } from '@/core/dashboard/health';
import { importParties } from '@/core/csv/parties';
import { addonGate, setReadOnly, writeGuard } from '@/core/license/guard';
import { moduleLicensed, resetLicenseState, setLicenseState, signLicense, verifyLicense } from '@/core/license/license';
import { overrideReadOnly } from '@/core/license/override';
import { claimDue, dispatchDue } from '@/core/outbox/dispatcher';
import { enqueueOutbox, getOutboxRow } from '@/core/outbox/outbox';
import { createParty, findPartyById } from '@/core/parties/parties';
import { clearPartyMergePorts, registerPartyMergePort } from '@/core/parties/merge-registry';
import { mergeParties } from '@/core/parties/merge';
import { createNullAdapters } from '@/core/ports/null-adapters';
import { ensureSettings, getSettings, updateSettings } from '@/core/settings/settings';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

function db() {
  resetLicenseState();
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  ensureSettings(handle.sqlite, TS);
  return handle;
}

function license(expiresAt: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signed = signLicense(
    {
      licenseId: 'lic-g1',
      modules: ['warehouse', 'sales'],
      addons: ['CR-14'],
      coreRange: '^0.1',
      issuedAt: '2026-12-01T00:00:00.000Z',
      expiresAt,
    },
    privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  );
  return verifyLicense(signed, {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    now: TS,
  });
}

test('Core alone boots, migrates, and serves health with no business module', () => {
  const { sqlite, cleanup } = db();
  try {
    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, true);
    assert.deepEqual(report.installedModules, []);
    assert.deepEqual(report.migrations, [{ module: 'core', version: 9 }]);
    assert.equal(report.license.reason, 'missing');
    assert.equal(getSettings(sqlite).timezone, 'Asia/Jakarta');
  } finally {
    cleanup();
  }
});

test('login, logout, and five failures lock the account', () => {
  const { sqlite, cleanup } = db();
  try {
    createUser(sqlite, { businessId: 'business', email: 'owner@example.com', name: 'Owner', password: 'rahasia-owner', role: 'owner' }, TS);
    const session = login(sqlite, 'owner@example.com', 'rahasia-owner', {}, TS);
    assert.equal(session.ok, true);
    if (session.ok) {
      assert.ok(findSession(sqlite, session.token, TS));
      deleteSession(sqlite, session.token);
      assert.equal(findSession(sqlite, session.token, TS), null);
    }

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const wrong = login(sqlite, 'owner@example.com', 'salah', {}, TS);
      assert.equal(wrong.ok, false);
      if (!wrong.ok) assert.equal(wrong.reason, 'invalid');
    }
    const fifth = login(sqlite, 'owner@example.com', 'salah', {}, TS);
    assert.equal(fifth.ok, false);
    if (!fifth.ok) assert.equal(fifth.reason, 'locked');
    const locked = login(sqlite, 'owner@example.com', 'rahasia-owner', {}, TS);
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.reason, 'locked');
  } finally {
    cleanup();
  }
});

test('settings persist and reject an invalid patch', () => {
  const { sqlite, cleanup } = db();
  try {
    const updated = updateSettings(sqlite, { name: 'Toko Batik', timezone: 'Asia/Jayapura', taxRateBp: 1100 }, TS);
    assert.equal(updated.name, 'Toko Batik');
    assert.equal(updated.timezone, 'Asia/Jayapura');
    assert.equal(updated.tax_rate_bp, 1100);
    assert.throws(() => updateSettings(sqlite, { taxRateBp: -1 }), /taxRateBp|invalid/i);
  } finally {
    cleanup();
  }
});

test('party import normalizes phone variants and writes nothing when one row is bad', () => {
  const { sqlite, cleanup } = db();
  try {
    const good = importParties(
      sqlite,
      [
        'name,phone,email,type,address,tags',
        '"Kain, Batik",+62 812-0000-0001,,customer,Jakarta,batik;retail',
        'Budi,081200000002,,customer,Bandung,',
        'Siti,6281200000003,,customer,,',
      ].join('\n'),
      TS,
    );
    assert.equal(good.ok, true, JSON.stringify(good.errors));
    assert.equal(good.imported, 3);
    const phones = (sqlite.prepare('SELECT phone FROM core_parties ORDER BY phone').all() as Array<{ phone: string }>).map(
      (row) => row.phone,
    );
    assert.deepEqual(phones, ['+6281200000001', '+6281200000002', '+6281200000003']);

    const bad = importParties(
      sqlite,
      ['name,phone', 'Joko,081200000010', 'Rusak,12345'].join('\n'),
      TS,
    );
    assert.equal(bad.ok, false);
    assert.equal(bad.imported, 0);
    assert.ok(bad.errors.length > 0);
    const count = sqlite.prepare("SELECT COUNT(*) AS n FROM core_parties WHERE name = 'Joko'").get() as { n: number };
    assert.equal(count.n, 0, 'no partial commit');
  } finally {
    cleanup();
  }
});

test('merge repoints two fake modules once and is idempotent', () => {
  const { sqlite, cleanup } = db();
  const calls: Array<{ module: string; from: string; to: string }> = [];
  try {
    clearPartyMergePorts();
    for (const moduleId of ['fake-a', 'fake-b']) {
      registerPartyMergePort(moduleId, {
        repoint(fromId, toId) {
          calls.push({ module: moduleId, from: fromId, to: toId });
          return moduleId === 'fake-a' ? 2 : 1;
        },
      });
    }

    const from = createParty(sqlite, { name: 'Pelanggan Lama', phone: '081200000020' }, TS).party;
    const to = createParty(sqlite, { name: 'Pelanggan Baru', phone: '081200000021' }, TS).party;
    const merged = mergeParties(sqlite, { fromId: from.id, toId: to.id, actorUserId: 'owner-1' }, { now: TS });
    assert.deepEqual(merged, { merged: true, candidatesMerged: 3 });
    assert.equal(calls.length, 2);

    const again = mergeParties(sqlite, { fromId: from.id, toId: to.id, actorUserId: 'owner-1' }, { now: TS });
    assert.deepEqual(again, { merged: false, candidatesMerged: 0 });
    assert.equal(findPartyById(sqlite, from.id)?.merged_into_id, to.id);
    assert.equal(calls.length, 2);
  } finally {
    clearPartyMergePorts();
    cleanup();
  }
});

test('an outbox restart reclaims an expired lease and delivers exactly once', async () => {
  const { sqlite, cleanup } = db();
  try {
    const envelope = {
      eventId: 'evt-1',
      event: 'core.backup.completed' as const,
      version: 1,
      occurredAt: TS.toISOString(),
      actorUserId: 'system',
      moduleId: 'core',
      data: { backupId: 'b1', sizeBytes: 1024, path: '/backups/b1.db' },
    };
    withTx(sqlite, (tx) => enqueueOutbox(tx, envelope, 'bus', TS));

    assert.equal(claimDue(sqlite, TS, 1000).length, 1);
    assert.equal(claimDue(sqlite, new Date(TS.getTime() + 500), 1000).length, 0);

    const delivered: string[] = [];
    const report = await dispatchDue(sqlite, {
      now: new Date(TS.getTime() + 1001),
      deliver: async (payload) => {
        delivered.push(payload.eventId);
      },
    });
    assert.deepEqual(report, { delivered: 1, retried: 0, dead: 0 });
    assert.deepEqual(delivered, ['evt-1']);
    assert.equal(getOutboxRow(sqlite, 'evt-1')?.status, 'delivered');

    const second = await dispatchDue(sqlite, {
      now: new Date(TS.getTime() + 2000),
      deliver: async (payload) => {
        delivered.push(payload.eventId);
      },
    });
    assert.equal(second.delivered, 0);
    assert.equal(delivered.length, 1);
  } finally {
    cleanup();
  }
});

test('an expired license disables module surfaces while Core stays writable', () => {
  const { sqlite, cleanup } = db();
  try {
    setLicenseState(license('2027-01-01T00:00:00.000Z'));
    assert.equal(moduleLicensed('warehouse'), true);

    setLicenseState(license('2020-01-01T00:00:00.000Z'));
    assert.equal(moduleLicensed('warehouse'), false);
    assert.equal(addonGate(moduleLicensed('warehouse')).ok, false);
    assert.equal(writeGuard().ok, true, 'ADR-015: a bad license is a soft failure');
  } finally {
    resetLicenseState();
    cleanup();
  }
});

test('a schema failure blocks writes and only uid 0 can lift it', () => {
  const { sqlite, cleanup } = db();
  try {
    setReadOnly('migration 0002 failed');
    const blocked = writeGuard();
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, 'schema_read_only');

    assert.equal(overrideReadOnly(sqlite, { uid: 1000, reason: 'dev' }, TS).ok, false);
    assert.equal(overrideReadOnly(sqlite, { uid: 0, reason: 'recover' }, TS).ok, true);
    assert.equal(writeGuard().ok, true);
  } finally {
    setReadOnly(null);
    cleanup();
  }
});

test('every null adapter returns its documented reason', async () => {
  const nulls = createNullAdapters();
  const stock = await nulls.stock.getAvailability('p', 'l');
  assert.equal(stock.ok, false);
  if (!stock.ok) assert.equal(stock.reason, 'unavailable');
  const location = await nulls.location.default();
  assert.equal(location.ok, false);
  if (!location.ok) assert.equal(location.reason, 'unavailable');
  const order = await nulls.order.getStatus('o');
  assert.equal(order.ok, false);
  if (!order.ok) assert.equal(order.reason, 'unavailable');
  const conversation = await nulls.conversation.listByParty('p', 10);
  assert.equal(conversation.ok, false);
  if (!conversation.ok) assert.equal(conversation.reason, 'unavailable');
  const payment = nulls.payment.createCharge(
    { orderId: 'o', amountIdr: 1, idempotencyKey: 'k' },
    { id: 't', depth: 0, sqlite: null as never },
  );
  assert.equal(payment.ok, false);
  if (!payment.ok) assert.equal(payment.reason, 'manual_only');
  const ai = await nulls.ai.complete({ moduleId: 'crm', prompt: 'x' });
  assert.equal(ai.ok, false);
  if (!ai.ok) assert.equal(ai.reason, 'disabled');
});
