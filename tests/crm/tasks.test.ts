import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { runDueJobs } from '@/core/jobs/jobs';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { createParty } from '@/core/parties/parties';
import { moveStage, stageHistory } from '@/modules/crm/pipeline';
import { ensureProfile, profileByParty } from '@/modules/crm/profiles';
import {
  createTask,
  createTaskDueHandler,
  ensureTaskDueJob,
  listTasks,
  partyTasks,
  setTaskStatus,
  taskById,
  taskDueJobKey,
} from '@/modules/crm/tasks';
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

test('a stage move records history, one event, and needs a reason', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const first = moveStage(sqlite, { partyId, to: 'contacted', reason: 'Balas DM', actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.from, 'lead');
    assert.equal(first.data.to, 'contacted');
    assert.equal(profileByParty(sqlite, partyId)?.stage, 'contacted');

    const second = moveStage(
      sqlite,
      { partyId, to: 'customer', reason: 'Bayar pesanan pertama', actorUserId: 'staff-1' },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(second.ok, true);
    const history = stageHistory(sqlite, partyId);
    assert.equal(history.length, 2);
    assert.deepEqual(
      history.map((row) => [row.from_stage, row.to_stage, row.reason]),
      [
        ['contacted', 'customer', 'Bayar pesanan pertama'],
        ['lead', 'contacted', 'Balas DM'],
      ],
    );
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'crm.stage.changed'").get() as { n: number }).n,
      2,
    );

    const noReason = moveStage(sqlite, { partyId, to: 'repeat', reason: '   ', actorUserId: 'owner-1' }, TS);
    assert.equal(noReason.ok, false);
    const unknown = moveStage(sqlite, { partyId, to: 'vip', reason: 'x', actorUserId: 'owner-1' }, TS);
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.match(unknown.message ?? '', /unknown stage/);
    const same = moveStage(sqlite, { partyId, to: 'customer', reason: 'x', actorUserId: 'owner-1' }, TS);
    assert.equal(same.ok, false);
    assert.equal(stageHistory(sqlite, partyId).length, 2);
    assert.equal(profileByParty(sqlite, partyId)?.stage, 'customer');
  } finally {
    cleanup();
  }
});

test('a due task alerts the owner once and only while it is open', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const due = createTask(
      sqlite,
      {
        partyId,
        title: 'Telepon ulang',
        dueAt: '2026-12-20T02:00:00.000Z',
        assigneeUserId: 'owner-1',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(due.ok, true, due.ok ? '' : due.message);
    if (!due.ok) return;
    const future = createTask(
      sqlite,
      {
        partyId,
        title: 'Kirim katalog',
        dueAt: '2026-12-25T02:00:00.000Z',
        assigneeUserId: 'owner-1',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(future.ok, true);

    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert) });
    const now = new Date('2026-12-20T03:00:00.000Z');
    const handlers = { [taskDueJobKey()]: createTaskDueHandler(sqlite, notifications, { now: () => now }) };

    const armed = withTx(sqlite, (tx) => ensureTaskDueJob(tx, new Date('2026-12-20T02:00:00.000Z')));
    assert.equal(armed.ok, true);
    assert.deepEqual(runDueJobs(sqlite, { now, handlers }), { ran: 1, failed: 0 });
    assert.deepEqual(
      sent.map((alert) => alert.conditionKey),
      [due.data.task.id],
    );
    assert.equal(sent[0].condition, 'task_due');

    withTx(sqlite, (tx) => {
      tx.sqlite.prepare("UPDATE core_jobs SET status = 'pending', run_at = ?").run(now.toISOString());
    });
    runDueJobs(sqlite, { now, handlers });
    assert.equal(sent.length, 1);

    const done = setTaskStatus(sqlite, { taskId: due.data.task.id, status: 'done', actorUserId: 'owner-1' }, now);
    assert.equal(done.ok, true);
    assert.deepEqual(
      partyTasks(sqlite, partyId).map((task) => task.status),
      ['open', 'done'],
    );
    assert.equal(listTasks(sqlite, { status: 'open' }).length, 1);
  } finally {
    cleanup();
  }
});

test('task status runs open to done or cancelled, then stops', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const created = createTask(
      sqlite,
      {
        partyId,
        title: 'Kirim penawaran',
        dueAt: '2026-12-20T02:00:00.000Z',
        assigneeUserId: 'staff-1',
        source: 'manual',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const taskId = created.data.task.id;
    assert.equal(created.data.task.status, 'open');
    assert.equal(created.data.task.completed_at, null);

    const invalid = setTaskStatus(sqlite, { taskId, status: 'archived', actorUserId: 'owner-1' }, TS);
    assert.equal(invalid.ok, false);
    const reopen = setTaskStatus(sqlite, { taskId, status: 'open', actorUserId: 'owner-1' }, TS);
    assert.equal(reopen.ok, false);

    const cancelled = setTaskStatus(
      sqlite,
      { taskId, status: 'cancelled', actorUserId: 'owner-1' },
      new Date('2026-12-12T00:00:00.000Z'),
    );
    assert.equal(cancelled.ok, true);
    if (!cancelled.ok) return;
    assert.equal(cancelled.data.task.status, 'cancelled');
    assert.equal(cancelled.data.task.completed_at, '2026-12-12T00:00:00.000Z');

    const again = setTaskStatus(sqlite, { taskId, status: 'done', actorUserId: 'owner-1' }, TS);
    assert.equal(again.ok, false);
    if (!again.ok) assert.match(again.message ?? '', /cancelled/);
    assert.equal(taskById(sqlite, taskId)?.status, 'cancelled');
  } finally {
    cleanup();
  }
});

test('a task needs a profile, a title, a due time, and an assignee', () => {
  const { sqlite, partyId, cleanup } = fixture();
  try {
    const stranger = createParty(sqlite, { name: 'Tanpa Profil', type: 'customer' }, TS).party.id;
    const cases: Array<[string, Parameters<typeof createTask>[1]]> = [
      ['unknown profile', { partyId: stranger, title: 'x', dueAt: '2026-12-20T02:00:00.000Z', assigneeUserId: 'owner-1', actorUserId: 'o' }],
      ['blank title', { partyId, title: '  ', dueAt: '2026-12-20T02:00:00.000Z', assigneeUserId: 'owner-1', actorUserId: 'o' }],
      ['bad due', { partyId, title: 'x', dueAt: 'tomorrow', assigneeUserId: 'owner-1', actorUserId: 'o' }],
      ['no assignee', { partyId, title: 'x', dueAt: '2026-12-20T02:00:00.000Z', assigneeUserId: '', actorUserId: 'o' }],
    ];
    for (const [label, input] of cases) {
      assert.equal(createTask(sqlite, input, TS).ok, false, label);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM crm_tasks').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});
