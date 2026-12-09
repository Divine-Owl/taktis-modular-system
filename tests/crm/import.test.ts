import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import { importContacts } from '@/modules/crm/import';
import { profileByParty } from '@/modules/crm/profiles';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CRM_DIR = join(import.meta.dirname, '../../drizzle/crm');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'crm', dir: CRM_DIR },
    ],
  });
}

function count(sqlite: ReturnType<typeof fixture>['sqlite'], table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

test('phone variants normalize and a dry run writes nothing', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const csv = [
      'name,phone',
      'Budi,0812-3456-7890',
      'Sari,+6281298765432',
      'Andi,0812 3456 7890',
      'Rina,081211112222',
    ].join('\n');
    const dry = importContacts(sqlite, { csv, dryRun: true, actorUserId: 'owner-1' }, TS);
    assert.equal(dry.ok, true, dry.ok ? '' : dry.message);
    if (!dry.ok) return;
    assert.equal(dry.data.dryRun, true);
    assert.equal(dry.data.committed, false);
    assert.equal(dry.data.created, 0);
    assert.deepEqual(
      dry.data.rows.map((row) => [row.name, row.phone, row.status]),
      [
        ['Budi', '+6281234567890', 'ok'],
        ['Sari', '+6281298765432', 'ok'],
        ['Andi', '+6281234567890', 'duplicate'],
        ['Rina', '+6281211112222', 'ok'],
      ],
    );
    assert.equal(dry.data.duplicates, 1);
    assert.equal(count(sqlite, 'core_parties'), 0);
    assert.equal(count(sqlite, 'crm_profiles'), 0);

    const committed = importContacts(sqlite, { csv, actorUserId: 'owner-1' }, TS);
    assert.equal(committed.ok, true);
    if (!committed.ok) return;
    assert.equal(committed.data.committed, true);
    assert.equal(committed.data.created, 3);
    assert.equal(count(sqlite, 'core_parties'), 3);
    assert.equal(count(sqlite, 'crm_profiles'), 3);
    const budi = sqlite.prepare("SELECT id FROM core_parties WHERE name = 'Budi'").get() as { id: string };
    assert.equal(profileByParty(sqlite, budi.id)?.source, 'import');
  } finally {
    cleanup();
  }
});

test('strict mode blocks the whole commit on one bad row', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const csv = ['name,phone', 'Budi,081234567890', ',081211112222', 'Sari,bukan-nomor'].join('\n');
    const strict = importContacts(sqlite, { csv, strict: true, actorUserId: 'owner-1' }, TS);
    assert.equal(strict.ok, true);
    if (!strict.ok) return;
    assert.equal(strict.data.committed, false);
    assert.equal(strict.data.created, 0);
    assert.equal(strict.data.errors, 2);
    assert.equal(count(sqlite, 'core_parties'), 0);

    const loose = importContacts(sqlite, { csv, actorUserId: 'owner-1' }, TS);
    assert.equal(loose.ok, true);
    if (!loose.ok) return;
    assert.equal(loose.data.committed, true);
    assert.equal(loose.data.created, 1);
    assert.equal(loose.data.errors, 2);
    assert.equal(count(sqlite, 'core_parties'), 1);
  } finally {
    cleanup();
  }
});

test('a phone that already belongs to a party is reported, not recreated', () => {
  const { sqlite, cleanup } = fixture();
  try {
    createParty(sqlite, { name: 'Budi Lama', phone: '081234567890', type: 'customer' }, TS);
    const result = importContacts(
      sqlite,
      { csv: ['name,phone', 'Budi,0812-3456-7890', 'Sari,081298765432'].join('\n'), actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.created, 1);
    assert.equal(result.data.duplicates, 1);
    assert.equal(result.data.rows[0].status, 'duplicate');
    assert.match(result.data.rows[0].message ?? '', /Budi Lama/);
    assert.equal(count(sqlite, 'core_parties'), 2);
  } finally {
    cleanup();
  }
});

test('a malformed csv fails before any write', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const empty = importContacts(sqlite, { csv: '   \n\n', actorUserId: 'owner-1' }, TS);
    assert.equal(empty.ok, false);
    const header = importContacts(sqlite, { csv: 'nama,telepon\nBudi,0812', actorUserId: 'owner-1' }, TS);
    assert.equal(header.ok, false);
    if (!header.ok) assert.match(header.message ?? '', /header/);
    assert.equal(count(sqlite, 'core_parties'), 0);
  } finally {
    cleanup();
  }
});
