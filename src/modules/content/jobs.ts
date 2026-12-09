import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import type { JobHandler } from '../../core/jobs/jobs';
import { scheduleJob } from '../../core/jobs/jobs';
import type { Alert } from '../../core/notifications/notifications';
import { rearmAlert } from '../../core/notifications/notifications';
import type { NotificationPort } from '../../core/ports/notification';
import { ok, type PortResult } from '../../core/ports/result';
import type { Tx } from '../../core/ports/tx';
import type { PostRow } from './schema';

export const POST_REMINDER_KIND = 'post.reminder';
/** Look ahead one hour: a post enters the reminder window 60 minutes early. */
export const REMINDER_LEAD_MS = 60 * 60 * 1000;
export const REMINDER_SCHEDULE = '*/5 * * * *';

export function postReminderJobKey(): string {
  return `content:${POST_REMINDER_KIND}`;
}

function nextTick(now: Date): string {
  const step = 5 * 60_000;
  return new Date(Math.floor(now.getTime() / step) * step + step).toISOString();
}

/**
 * CT-10: the reminder is one recurring sweep, not one job per post, because the
 * scheduler keeps a unique index on module, kind, and run time: two posts due in
 * the same minute would collide. The sweep is idempotent.
 */
export function ensurePostReminderJob(tx: Tx, now = new Date()): PortResult<{ jobId: string | null }> {
  const existing = tx.sqlite
    .prepare(
      "SELECT id FROM core_jobs WHERE module_id = 'content' AND kind = ? AND status IN ('pending', 'leased') LIMIT 1",
    )
    .get(POST_REMINDER_KIND) as { id: string } | undefined;
  if (existing) return ok({ jobId: existing.id });

  const scheduled = scheduleJob(
    tx,
    {
      moduleId: 'content',
      kind: POST_REMINDER_KIND,
      name: 'content.post.reminder',
      runAt: nextTick(now),
      schedule: REMINDER_SCHEDULE,
    },
    now,
  );
  if (!scheduled.ok) return scheduled as PortResult<{ jobId: string | null }>;
  return ok({ jobId: scheduled.data.jobId });
}

export function duePosts(sqlite: Database.Database, now: Date, leadMs = REMINDER_LEAD_MS): PostRow[] {
  return sqlite
    .prepare(
      `SELECT * FROM cnt_posts
       WHERE status = 'scheduled' AND scheduled_at IS NOT NULL
         AND scheduled_at > ? AND scheduled_at <= ?
       ORDER BY scheduled_at, id`,
    )
    .all(now.toISOString(), new Date(now.getTime() + leadMs).toISOString()) as PostRow[];
}

export interface ReminderOptions {
  now?: () => Date;
  leadMs?: number;
  deliver?: (alert: Alert) => void;
}

/**
 * The sweep alerts the owner once per post inside the lead window. A post that
 * was cancelled or rescheduled leaves the window and is skipped. The alert
 * state row is the second guard: a replayed or concurrent sweep sends once.
 */
export function createPostReminderHandler(
  sqlite: Database.Database,
  notifications: NotificationPort,
  options: ReminderOptions = {},
): JobHandler {
  return () => {
    const now = options.now ? options.now() : new Date();
    for (const post of duePosts(sqlite, now, options.leadMs)) {
      const title = 'Pengingat jadwal konten';
      const body = `Post ${post.title || post.caption.slice(0, 40)} dijadwalkan ${post.scheduled_at} (${post.platform}).`;
      const alertValue = { condition: 'post_due' as const, conditionKey: post.id, title, body };
      const result = withTx(sqlite, (tx) => notifications.alert(alertValue, tx));
      if (!result.ok) throw new Error(result.message ?? 'reminder alert failed');
      if (result.data.sent) options.deliver?.(alertValue);
    }
  };
}

/** Re-arms one post so a later reminder can fire again. */
export function rearmPostReminder(sqlite: Database.Database, postId: string): void {
  rearmAlert(sqlite, `post_due:${postId}`);
}
