import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { dashboardCards } from '@/core/dashboard/cards';
import { MODULE_MANIFESTS } from '@/core/manifest/registry.generated';
import { visibleNav } from '@/core/settings/nav';
import { createParty } from '@/core/parties/parties';
import { crmCardSummary, manifest } from '@/modules/crm/manifest';
import { moveStage } from '@/modules/crm/pipeline';
import { ensureProfile } from '@/modules/crm/profiles';
import { createTask } from '@/modules/crm/tasks';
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

test('the crm manifest declares its surface and lands in the generated registry', () => {
  assert.equal(manifest.id, 'crm');
  assert.deepEqual(manifest.requires, [{ id: 'core', range: '^0.1' }]);
  assert.deepEqual(
    manifest.permissions.map((permission) => permission.key),
    ['crm.write'],
  );
  assert.deepEqual(
    manifest.navItems.map((item) => item.key),
    ['crm.customers'],
  );
  assert.deepEqual(
    manifest.jobs.map((job) => job.kind),
    ['task.due'],
  );
  assert.deepEqual(manifest.eventsProduced, ['crm.stage.changed']);
  assert.equal(manifest.portsProvided.includes('PartyMergePort'), true);
  assert.deepEqual(
    manifest.migrations.map((migration) => migration.file),
    ['0001_init.sql', '0002_broadcast.sql'],
  );

  const registered = MODULE_MANIFESTS.find((entry) => entry.id === 'crm');
  assert.ok(registered);
  assert.equal(registered?.dashboard?.label, 'Pelanggan');

  const nav = visibleNav(['crm'], 'staff');
  assert.deepEqual(
    nav.map((item) => item.href),
    ['/crm'],
  );
  assert.deepEqual(visibleNav([], 'owner'), []);
});

test('the dashboard card computes leads, due tasks, and repeat share', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const make = (name: string, stage: 'lead' | 'customer' | 'repeat'): string => {
      const partyId = createParty(sqlite, { name, type: 'customer' }, TS).party.id;
      ensureProfile(sqlite, { partyId, actorUserId: 'owner-1' }, TS);
      if (stage !== 'lead') {
        moveStage(sqlite, { partyId, to: stage, reason: 'fixture', actorUserId: 'owner-1' }, TS);
      }
      return partyId;
    };
    const lead = make('Lead', 'lead');
    make('Customer', 'customer');
    make('Repeat', 'repeat');
    createTask(
      sqlite,
      { partyId: lead, title: 'Telpon', dueAt: '2026-12-09T02:00:00.000Z', assigneeUserId: 'owner-1', actorUserId: 'owner-1' },
      TS,
    );

    assert.equal(crmCardSummary(sqlite, new Date('2026-12-10T00:00:00.000Z')), '1 lead · 1 tugas jatuh tempo · 50% repeat');

    const cards = dashboardCards(MODULE_MANIFESTS, ['crm'], sqlite);
    const card = cards.find((entry) => entry.moduleId === 'crm');
    assert.ok(card);
    assert.equal(card?.href, '/crm');
    assert.equal(card?.label, 'Pelanggan');
    assert.match(card?.summary ?? '', /lead/);
  } finally {
    cleanup();
  }
});

test('a missing table falls back to the static summary instead of breaking the dashboard', () => {
  const { sqlite, cleanup } = fixture();
  try {
    sqlite.prepare('DROP TABLE crm_tasks').run();
    const cards = dashboardCards(MODULE_MANIFESTS, ['crm'], sqlite);
    const card = cards.find((entry) => entry.moduleId === 'crm');
    assert.equal(card?.summary, manifest.dashboard?.summary);
    assert.equal(card?.summary, 'Pipeline, interaksi, tugas, dan impor kontak.');
  } finally {
    cleanup();
  }
});
