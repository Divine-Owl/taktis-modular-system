import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { runDueJobs } from '@/core/jobs/jobs';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { approvePost, schedulePost, submitForReview } from '@/modules/content/approval';
import { duplicatePost } from '@/modules/content/duplicate';
import {
  REMINDER_SCHEDULE,
  createPostReminderHandler,
  duePosts,
  ensurePostReminderJob,
  postReminderJobKey,
  rearmPostReminder,
} from '@/modules/content/jobs';
import { createPost, postById, postHashtags } from '@/modules/content/posts';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CONTENT_DIR = join(import.meta.dirname, '../../drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
  });
  const asset = (id: string): string => {
    handle.sqlite
      .prepare(
        `INSERT INTO core_files (id, module_id, path, filename, mime_type, size, checksum, created_at)
         VALUES (?, 'content', '2026/12/x', 'foto.jpg', 'image/jpeg', 10, 'abc', ?)`,
      )
      .run(id, TS.toISOString());
    handle.sqlite
      .prepare('INSERT INTO cnt_assets (id, file_id, kind, tags, alt_text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, id, 'image', 'produk', 'Foto produk', 'owner-1', TS.toISOString());
    return id;
  };
  return { ...handle, asset };
}

function scheduledPost(sqlite: ReturnType<typeof fixture>['sqlite'], scheduledAt: string): string {
  const created = createPost(
    sqlite,
    { caption: 'Promo minggu ini', platform: 'instagram', hashtags: ['promo'], actorUserId: 'owner-1' },
    TS,
  );
  assert.equal(created.ok, true, created.ok ? '' : created.message);
  if (!created.ok) throw new Error('post fixture failed');
  const postId = created.data.post.id;
  assert.equal(submitForReview(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  assert.equal(approvePost(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  const scheduled = schedulePost(sqlite, { postId, actorUserId: 'owner-1', scheduledAt }, TS);
  assert.equal(scheduled.ok, true, scheduled.ok ? '' : scheduled.message);
  return postId;
}

function alerts(): { deliver: (alert: Alert) => void; sent: Alert[] } {
  const sent: Alert[] = [];
  return { deliver: (alert) => sent.push(alert), sent };
}

test('scheduling arms one recurring reminder sweep, and arming is idempotent', () => {
  const { sqlite, cleanup } = fixture();
  try {
    scheduledPost(sqlite, '2026-12-20T02:00:00.000Z');
    const jobs = sqlite.prepare('SELECT kind, schedule, module_id, status FROM core_jobs').all() as Array<{
      kind: string;
      schedule: string | null;
      module_id: string;
      status: string;
    }>;
    assert.deepEqual(jobs, [
      { kind: 'post.reminder', schedule: REMINDER_SCHEDULE, module_id: 'content', status: 'pending' },
    ]);

    const again = withTx(sqlite, (tx) => ensurePostReminderJob(tx, new Date('2026-12-10T00:05:00.000Z')));
    assert.equal(again.ok, true);
    if (again.ok) assert.ok(again.data.jobId);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_jobs').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('one reminder per due post, even when the sweep is replayed', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const first = scheduledPost(sqlite, '2026-12-20T02:00:00.000Z');
    const second = scheduledPost(sqlite, '2026-12-20T02:03:00.000Z');
    const spy = alerts();
    const notifications = createNotificationPort(sqlite, { deliver: spy.deliver });
    const now = new Date('2026-12-20T01:20:00.000Z');
    const handlers = {
      [postReminderJobKey()]: createPostReminderHandler(sqlite, notifications, { now: () => now }),
    };
    assert.deepEqual(
      duePosts(sqlite, now).map((post) => post.id),
      [first, second],
    );
    const run = runDueJobs(sqlite, { now, handlers });
    assert.deepEqual(run, { ran: 1, failed: 0 });
    assert.deepEqual(
      spy.sent.map((alert) => alert.conditionKey),
      [first, second],
    );
    assert.equal(spy.sent[0].condition, 'post_due');

    const replay = withTx(sqlite, (tx) => ensurePostReminderJob(tx, new Date('2026-12-20T01:21:00.000Z')));
    assert.equal(replay.ok, true);
    sqlite.prepare("UPDATE core_jobs SET status = 'pending', run_at = ? WHERE kind = 'post.reminder'").run(now.toISOString());
    const secondRun = runDueJobs(sqlite, { now, handlers });
    assert.deepEqual(secondRun, { ran: 1, failed: 0 });
    assert.equal(spy.sent.length, 2, 'the sweep must not alert the same post twice inside the window');

    rearmPostReminder(sqlite, first);
    sqlite.prepare("UPDATE core_jobs SET status = 'pending', run_at = ? WHERE kind = 'post.reminder'").run(now.toISOString());
    runDueJobs(sqlite, { now, handlers });
    assert.equal(spy.sent.length, 3);
    assert.deepEqual(
      spy.sent.map((alert) => alert.conditionKey),
      [first, second, first],
    );
  } finally {
    cleanup();
  }
});

test('two workers claim the reminder sweep once, because the lease is exclusive', () => {
  const { sqlite, cleanup } = fixture();
  try {
    scheduledPost(sqlite, '2026-12-20T02:00:00.000Z');
    const spy = alerts();
    const notifications = createNotificationPort(sqlite, { deliver: spy.deliver });
    const now = new Date('2026-12-20T01:20:00.000Z');
    const handlers = {
      [postReminderJobKey()]: createPostReminderHandler(sqlite, notifications, { now: () => now }),
    };

    const workerA = runDueJobs(sqlite, { now, handlers });
    const workerB = runDueJobs(sqlite, { now, handlers });
    assert.deepEqual(workerA, { ran: 1, failed: 0 });
    assert.deepEqual(workerB, { ran: 0, failed: 0 });
    assert.equal(spy.sent.length, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_job_runs').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('a cancelled, rescheduled, or past post is out of the reminder window', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const now = new Date('2026-12-20T01:20:00.000Z');
    const cancelled = scheduledPost(sqlite, '2026-12-20T02:00:00.000Z');
    sqlite.prepare("UPDATE cnt_posts SET status = 'cancelled' WHERE id = ?").run(cancelled);

    const rescheduled = scheduledPost(sqlite, '2026-12-20T02:00:00.000Z');
    sqlite.prepare('UPDATE cnt_posts SET scheduled_at = ? WHERE id = ?').run('2026-12-22T02:00:00.000Z', rescheduled);

    const tooEarly = scheduledPost(sqlite, '2026-12-20T03:00:00.000Z');
    const inPast = scheduledPost(sqlite, '2026-12-19T02:00:00.000Z');

    assert.deepEqual(duePosts(sqlite, now), []);

    const spy = alerts();
    const notifications = createNotificationPort(sqlite, { deliver: spy.deliver });
    const handlers = { [postReminderJobKey()]: createPostReminderHandler(sqlite, notifications, { now: () => now }) };
    runDueJobs(sqlite, { now, handlers });
    assert.equal(spy.sent.length, 0);

    sqlite.prepare("UPDATE cnt_posts SET status = 'scheduled' WHERE id = ?").run(tooEarly);
    assert.equal(duePosts(sqlite, new Date('2026-12-20T02:30:00.000Z')).length, 1);
    assert.equal(postById(sqlite, inPast)?.status, 'scheduled');
  } finally {
    cleanup();
  }
});

test('duplicating a post copies content and media, never the published state', () => {
  const { sqlite, asset, cleanup } = fixture();
  try {
    const media = asset('asset-1');
    const created = createPost(
      sqlite,
      {
        caption: 'Caption asli',
        title: 'Judul asli',
        platform: 'tiktok',
        assetId: media,
        hashtags: ['promo', 'akhir-tahun'],
        scheduledAt: '2026-12-20T02:00:00.000Z',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const sourceId = created.data.post.id;

    sqlite
      .prepare(
        "UPDATE cnt_posts SET status = 'published', published_at = ?, provider_post_id = 'pid-1', public_url = 'https://x/1' WHERE id = ?",
      )
      .run(TS.toISOString(), sourceId);

    const copy = duplicatePost(sqlite, { postId: sourceId, actorUserId: 'staff-1' }, new Date('2026-12-11T00:00:00.000Z'));
    assert.equal(copy.ok, true, copy.ok ? '' : copy.message);
    if (!copy.ok) return;
    const post = copy.data.post;

    assert.notEqual(post.id, sourceId);
    assert.equal(post.caption, 'Caption asli');
    assert.equal(post.title, 'Judul asli');
    assert.equal(post.platform, 'tiktok');
    assert.equal(post.asset_id, media);
    assert.equal(post.scheduled_at, '2026-12-20T02:00:00.000Z');
    assert.equal(post.status, 'draft');
    assert.equal(post.published_at, null);
    assert.equal(post.provider_post_id, null);
    assert.equal(post.public_url, null);
    assert.equal(post.approved_at, null);
    assert.equal(post.created_by, 'staff-1');
    assert.deepEqual(postHashtags(sqlite, post.id), ['akhir-tahun', 'promo']);
    assert.equal(postById(sqlite, sourceId)?.status, 'published');

    const missing = duplicatePost(sqlite, { postId: 'nope', actorUserId: 'staff-1' }, TS);
    assert.equal(missing.ok, false);
  } finally {
    cleanup();
  }
});
