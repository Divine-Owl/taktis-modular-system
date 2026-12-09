import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import {
  doNotContact,
  ensureProfile,
  listProfiles,
  profileByParty,
  setDoNotContact,
  updateProfile,
} from '@/modules/crm/profiles';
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
  const party = (input: { name: string; phone?: string; type?: 'customer' | 'supplier' | 'both' }): string =>
    createParty(handle.sqlite, { name: input.name, phone: input.phone, type: input.type ?? 'customer' }, TS).party.id;
  return { ...handle, party };
}

test('a customer party gets exactly one profile', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const partyId = party({ name: 'Budi', phone: '081234567890' });
    const created = ensureProfile(
      sqlite,
      {
        partyId,
        stage: 'contacted',
        source: 'instagram',
        notes: 'Tanya harga kursi',
        birthday: '1990-04-02',
        tags: ['prospek', 'jakarta'],
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;
    assert.equal(created.data.created, true);
    assert.equal(created.data.profile.stage, 'contacted');
    assert.equal(created.data.profile.name, 'Budi');
    assert.equal(created.data.profile.phone, '+6281234567890');
    assert.deepEqual(created.data.profile.tags, ['prospek', 'jakarta']);
    assert.equal(created.data.profile.birthday, '1990-04-02');
    assert.equal(created.data.profile.do_not_contact, false);

    const again = ensureProfile(sqlite, { partyId, stage: 'customer', actorUserId: 'owner-1' }, TS);
    assert.equal(again.ok, true);
    if (again.ok) {
      assert.equal(again.data.created, false);
      assert.equal(again.data.profile.stage, 'contacted');
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM crm_profiles').get() as { n: number }).n, 1);
    assert.equal(listProfiles(sqlite).length, 1);
    assert.equal(listProfiles(sqlite, { stage: 'customer' }).length, 0);
    assert.equal(profileByParty(sqlite, 'nope'), null);
  } finally {
    cleanup();
  }
});

test('a supplier, an unknown party, or a merged party cannot take a profile', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const supplier = party({ name: 'Toko Kayu', type: 'supplier' });
    const supplierProfile = ensureProfile(sqlite, { partyId: supplier, actorUserId: 'owner-1' }, TS);
    assert.equal(supplierProfile.ok, false);
    if (!supplierProfile.ok) assert.match(supplierProfile.message ?? '', /not a customer/);

    const missing = ensureProfile(sqlite, { partyId: 'nope', actorUserId: 'owner-1' }, TS);
    assert.equal(missing.ok, false);

    const both = party({ name: 'Serba Usaha', type: 'both' });
    assert.equal(ensureProfile(sqlite, { partyId: both, actorUserId: 'owner-1' }, TS).ok, true);

    const losing = party({ name: 'Budi Lama' });
    const winning = party({ name: 'Budi Baru' });
    sqlite.prepare('UPDATE core_parties SET merged_into_id = ? WHERE id = ?').run(winning, losing);
    const merged = ensureProfile(sqlite, { partyId: losing, actorUserId: 'owner-1' }, TS);
    assert.equal(merged.ok, false);
    if (!merged.ok) assert.match(merged.message ?? '', /merged into/);

    const badBirthday = ensureProfile(
      sqlite,
      { partyId: party({ name: 'Sari' }), birthday: '02/04/1990', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(badBirthday.ok, false);
  } finally {
    cleanup();
  }
});

test('the do-not-contact flag lives on the Core party and is readable here', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const partyId = party({ name: 'Rina' });
    assert.equal(ensureProfile(sqlite, { partyId, actorUserId: 'owner-1' }, TS).ok, true);
    assert.equal(doNotContact(sqlite, partyId), false);

    const set = setDoNotContact(sqlite, { partyId, doNotContact: true, actorUserId: 'owner-1' }, TS);
    assert.equal(set.ok, true);
    if (set.ok) assert.equal(set.data.doNotContact, true);
    assert.equal(doNotContact(sqlite, partyId), true);
    assert.equal(
      (sqlite.prepare('SELECT do_not_contact FROM core_parties WHERE id = ?').get(partyId) as { do_not_contact: number })
        .do_not_contact,
      1,
    );
    assert.equal(profileByParty(sqlite, partyId)?.do_not_contact, true);

    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.equal(
      tables.some((name) => name.includes('consent')),
      false,
    );
    assert.deepEqual(
      tables.filter((name) => name.startsWith('crm_')).sort(),
      ['crm_interactions', 'crm_merge_candidates', 'crm_profiles', 'crm_stage_moves', 'crm_tasks'],
    );

    const missing = setDoNotContact(sqlite, { partyId: 'nope', doNotContact: true, actorUserId: 'owner-1' }, TS);
    assert.equal(missing.ok, false);
  } finally {
    cleanup();
  }
});

test('profile editing touches notes, source, birthday, and Core tags but not the stage', () => {
  const { sqlite, party, cleanup } = fixture();
  try {
    const partyId = party({ name: 'Andi', type: 'customer' });
    ensureProfile(sqlite, { partyId, actorUserId: 'owner-1' }, TS);

    const edited = updateProfile(
      sqlite,
      {
        partyId,
        source: 'whatsapp',
        notes: 'Minta katalog',
        birthday: '1988-01-31',
        tags: ['pelanggan', 'bandung'],
        actorUserId: 'owner-1',
      },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(edited.ok, true, edited.ok ? '' : edited.message);
    if (!edited.ok) return;
    assert.equal(edited.data.profile.source, 'whatsapp');
    assert.equal(edited.data.profile.notes, 'Minta katalog');
    assert.deepEqual(edited.data.profile.tags, ['pelanggan', 'bandung']);
    assert.equal(edited.data.profile.updated_at, '2026-12-11T00:00:00.000Z');

    const stage = updateProfile(sqlite, { partyId, stage: 'repeat', actorUserId: 'owner-1' }, TS);
    assert.equal(stage.ok, false);
    if (!stage.ok) assert.match(stage.message ?? '', /moveStage/);
  } finally {
    cleanup();
  }
});
