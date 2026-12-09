import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import type { JobHandler } from '../../core/jobs/jobs';
import { scheduleJob } from '../../core/jobs/jobs';
import type { Alert } from '../../core/notifications/notifications';
import type { NotificationPort } from '../../core/ports/notification';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { Tx } from '../../core/ports/tx';
import type { TaskRow, TaskStatus } from './schema';

export const TASK_DUE_KIND = 'task.due';
export const TASK_DUE_SCHEDULE = '*/5 * * * *';

export function taskDueJobKey(): string {
  return `crm:${TASK_DUE_KIND}`;
}

function nextTick(now: Date): string {
  const step = 5 * 60_000;
  return new Date(Math.floor(now.getTime() / step) * step + step).toISOString();
}

export function taskById(sqlite: Database.Database, taskId: string): TaskRow | null {
  return (sqlite.prepare('SELECT * FROM crm_tasks WHERE id = ?').get(taskId) as TaskRow | undefined) ?? null;
}

export function partyTasks(sqlite: Database.Database, partyId: string, limit = 100): TaskRow[] {
  return sqlite
    .prepare('SELECT * FROM crm_tasks WHERE party_id = ? ORDER BY status = \'open\' DESC, due_at, id LIMIT ?')
    .all(partyId, limit) as TaskRow[];
}

export function listTasks(
  sqlite: Database.Database,
  filter: { status?: TaskStatus; assigneeUserId?: string; limit?: number } = {},
): TaskRow[] {
  const clauses: string[] = [];
  const values: string[] = [];
  if (filter.status) {
    clauses.push('status = ?');
    values.push(filter.status);
  }
  if (filter.assigneeUserId) {
    clauses.push('assignee_user_id = ?');
    values.push(filter.assigneeUserId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return sqlite
    .prepare(`SELECT * FROM crm_tasks ${where} ORDER BY due_at, id LIMIT ?`)
    .all(...values, filter.limit ?? 200) as TaskRow[];
}

/** CM-05: a task has a party, a due time, and an assignee. */
export function createTask(
  sqlite: Database.Database,
  input: {
    partyId: string;
    title: string;
    dueAt: string;
    assigneeUserId: string;
    source?: string;
    actorUserId: string;
  },
  now = new Date(),
): PortResult<{ task: TaskRow }> {
  if (input.title.trim() === '') return fail('conflict', 'task title is required');
  const due = new Date(input.dueAt);
  if (Number.isNaN(due.getTime())) return fail('conflict', 'task due time is invalid');
  if (input.assigneeUserId.trim() === '') return fail('conflict', 'task assignee is required');
  const profile = sqlite.prepare('SELECT id FROM crm_profiles WHERE party_id = ?').get(input.partyId) as
    | { id: string }
    | undefined;
  if (!profile) return fail('conflict', 'profile not found');

  const ts = now.toISOString();
  const id = randomUUID();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO crm_tasks (id, party_id, title, due_at, assignee_user_id, status, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      )
      .run(
        id,
        input.partyId,
        input.title.trim(),
        due.toISOString(),
        input.assigneeUserId,
        (input.source ?? '').trim(),
        ts,
        ts,
      );
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.task.created',
        entityType: 'task',
        entityId: id,
        metadata: { partyId: input.partyId, dueAt: due.toISOString() },
      },
      now,
    );
    const task = taskById(tx.sqlite, id);
    if (!task) return fail('conflict', 'task was not stored');
    return ok({ task });
  });
}

/** open can finish or cancel; done and cancelled are terminal. */
export function setTaskStatus(
  sqlite: Database.Database,
  input: { taskId: string; status: TaskStatus | string; actorUserId: string },
  now = new Date(),
): PortResult<{ task: TaskRow }> {
  const task = taskById(sqlite, input.taskId);
  if (!task) return fail('conflict', 'task not found');
  if (input.status !== 'open' && input.status !== 'done' && input.status !== 'cancelled') {
    return fail('conflict', `unknown task status: ${input.status}`);
  }
  if (task.status !== 'open') return fail('conflict', `task is ${task.status}`);
  if (input.status === 'open') return fail('conflict', 'task is already open');

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare('UPDATE crm_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?')
      .run(input.status, ts, ts, task.id);
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.task.status',
        entityType: 'task',
        entityId: task.id,
        metadata: { from: task.status, to: input.status },
      },
      now,
    );
    const updated = taskById(tx.sqlite, task.id);
    if (!updated) return fail('conflict', 'task was not stored');
    return ok({ task: updated });
  });
}

export function dueTasks(sqlite: Database.Database, now: Date, lookAheadMs = 0): TaskRow[] {
  return sqlite
    .prepare("SELECT * FROM crm_tasks WHERE status = 'open' AND due_at <= ? ORDER BY due_at, id")
    .all(new Date(now.getTime() + lookAheadMs).toISOString()) as TaskRow[];
}

/** CM-05: the due sweep is idempotent and shares the Core job lease. */
export function ensureTaskDueJob(tx: Tx, now = new Date()): PortResult<{ jobId: string | null }> {
  const existing = tx.sqlite
    .prepare("SELECT id FROM core_jobs WHERE module_id = 'crm' AND kind = ? AND status IN ('pending', 'leased') LIMIT 1")
    .get(TASK_DUE_KIND) as { id: string } | undefined;
  if (existing) return ok({ jobId: existing.id });

  const scheduled = scheduleJob(
    tx,
    {
      moduleId: 'crm',
      kind: TASK_DUE_KIND,
      name: 'crm.task.due',
      runAt: nextTick(now),
      schedule: TASK_DUE_SCHEDULE,
    },
    now,
  );
  if (!scheduled.ok) return scheduled as PortResult<{ jobId: string | null }>;
  return ok({ jobId: scheduled.data.jobId });
}

export interface TaskAlertOptions {
  now?: () => Date;
  deliver?: (alert: Alert) => void;
}

/** One owner alert per due task; the alert state row dedupes replays. */
export function createTaskDueHandler(
  sqlite: Database.Database,
  notifications: NotificationPort,
  options: TaskAlertOptions = {},
): JobHandler {
  return () => {
    const now = options.now ? options.now() : new Date();
    for (const task of dueTasks(sqlite, now)) {
      const title = 'Tugas CRM jatuh tempo';
      const body = `${task.title} (${task.due_at}).`;
      const alertValue = { condition: 'task_due' as const, conditionKey: task.id, title, body };
      const result = withTx(sqlite, (tx) => notifications.alert(alertValue, tx));
      if (!result.ok) throw new Error(result.message ?? 'task alert failed');
      if (result.data.sent) options.deliver?.(alertValue);
    }
  };
}
