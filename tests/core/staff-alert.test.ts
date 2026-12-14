import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { listAudit } from '@/core/audit/audit';
import { outboxCount } from '@/core/outbox/outbox';
import {
  createOutboxNotificationPort,
  recordMasterDataChange,
} from '@/core/notifications/staff-master-data-alert';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-14T00:00:00.000Z');

function coreDb() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('staff master-data change writes audit rows and 1 combined core_outbox alert row', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const notifications = createOutboxNotificationPort(sqlite, () => TS);
    withTx(sqlite, (tx) => {
      recordMasterDataChange(
        sqlite,
        notifications,
        tx,
        {
          actor: { id: 'staff-1', role: 'staff', name: 'Budi' },
          actions: [
            {
              action: 'supplier_created',
              entityType: 'party',
              entityId: 'sup-1',
              summary: 'Pemasok baru: PT Maju Jaya',
            },
            {
              action: 'prefix_bound',
              entityType: 'supplier_prefix',
              entityId: 'MTA-',
              summary: 'Prefix MTA- -> PT Maju Jaya',
            },
          ],
        },
        TS,
      );
    });

    const audits = listAudit(sqlite);
    assert.equal(audits.length, 2);
    assert.equal(audits.every((a) => a.actor_user_id === 'staff-1'), true);
    assert.deepEqual(
      audits.map((a) => a.action).sort(),
      ['prefix_bound', 'supplier_created'],
    );

    assert.equal(outboxCount(sqlite, 'pending'), 1);
    const outboxRow = sqlite.prepare('SELECT * FROM core_outbox LIMIT 1').get() as {
      event: string;
      target: string;
      payload: string;
    };
    assert.equal(outboxRow.target, 'owner_alert');
    const payload = JSON.parse(outboxRow.payload) as {
      condition: string;
      title: string;
      body: string;
    };
    assert.equal(payload.condition, 'master_data_changed');
    assert.match(payload.body, /PT Maju Jaya/);
    assert.match(payload.body, /MTA-/);
  } finally {
    cleanup();
  }
});

test('owner master-data change writes audit rows and 0 core_outbox rows', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const notifications = createOutboxNotificationPort(sqlite, () => TS);
    withTx(sqlite, (tx) => {
      recordMasterDataChange(
        sqlite,
        notifications,
        tx,
        {
          actor: { id: 'owner-1', role: 'owner', name: 'Pak Bos' },
          actions: [
            {
              action: 'supplier_created',
              entityType: 'party',
              entityId: 'sup-2',
              summary: 'Pemasok baru: CV Sentosa',
            },
            {
              action: 'prefix_bound',
              entityType: 'supplier_prefix',
              entityId: 'CVS-',
              summary: 'Prefix CVS- -> CV Sentosa',
            },
          ],
        },
        TS,
      );
    });

    const audits = listAudit(sqlite);
    assert.equal(audits.length, 2);
    assert.equal(outboxCount(sqlite), 0);
  } finally {
    cleanup();
  }
});

test('staff alert and audit logs roll back when transaction throws', () => {
  const { sqlite, cleanup } = coreDb();
  try {
    const notifications = createOutboxNotificationPort(sqlite, () => TS);
    assert.throws(() => {
      withTx(sqlite, (tx) => {
        recordMasterDataChange(
          sqlite,
          notifications,
          tx,
          {
            actor: { id: 'staff-1', role: 'staff' },
            actions: [
              {
                action: 'supplier_created',
                entityType: 'party',
                entityId: 'sup-3',
                summary: 'Pemasok baru: Gagal',
              },
            ],
          },
          TS,
        );
        throw new Error('forced rollback');
      });
    }, /forced rollback/);

    assert.equal(listAudit(sqlite).length, 0);
    assert.equal(outboxCount(sqlite), 0);
  } finally {
    cleanup();
  }
});
