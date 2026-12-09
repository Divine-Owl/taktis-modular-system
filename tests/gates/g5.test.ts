import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTx } from '@/core/db/tx';
import { runDueJobs } from '@/core/jobs/jobs';
import { createNotificationPort, type Alert } from '@/core/notifications/notifications';
import { approvePost, cancelPost, rejectPost, schedulePost, submitForReview } from '@/modules/content/approval';
import { calendarMonth, jakartaDate } from '@/modules/content/calendar';
import { duplicatePost } from '@/modules/content/duplicate';
import { createPostReminderHandler, postReminderJobKey } from '@/modules/content/jobs';
import { manifest } from '@/modules/content/manifest';
import { createPost, postById, postHashtags } from '@/modules/content/posts';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const CONTENT_DIR = join(ROOT, 'drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
  });
  const draft = (caption = 'Promo') => {
    const created = createPost(handle.sqlite, { caption, platform: 'instagram', actorUserId: 'owner-1' }, TS);
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) throw new Error('post fixture failed');
    return created.data.post;
  };
  return { ...handle, draft };
}

test('an unapproved post can never reach the calendar', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const post = draft();
    const direct = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);
    assert.equal(direct.ok, false);
    if (!direct.ok) assert.match(direct.message ?? '', /draft -> scheduled/);
    assert.equal(postById(sqlite, post.id)?.status, 'draft');
    assert.equal(calendarMonth(sqlite, '2026-12').flatMap((day) => day.posts).length, 0);

    assert.equal(submitForReview(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS).ok, true);
    const beforeApproval = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS);
    assert.equal(beforeApproval.ok, false);
    assert.equal(postById(sqlite, post.id)?.status, 'review');

    const blankReject = rejectPost(sqlite, { postId: post.id, actorUserId: 'owner-1', note: '  ' }, TS);
    assert.equal(blankReject.ok, false);
    assert.equal(postById(sqlite, post.id)?.status, 'review');

    assert.equal(approvePost(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS).ok, true);
    const approved = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);
    assert.equal(approved.ok, true, approved.ok ? '' : approved.message);
    assert.equal(calendarMonth(sqlite, '2026-12').flatMap((day) => day.posts).length, 1);
  } finally {
    cleanup();
  }
});

test('Jakarta time decides the month of a late UTC post', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const november = draft('Malam November');
    submitForReview(sqlite, { postId: november.id, actorUserId: 'owner-1' }, TS);
    approvePost(sqlite, { postId: november.id, actorUserId: 'owner-1' }, TS);
    schedulePost(sqlite, { postId: november.id, actorUserId: 'owner-1', scheduledAt: '2026-11-30T16:00:00.000Z' }, TS);

    const december = draft('Dini hari Desember');
    submitForReview(sqlite, { postId: december.id, actorUserId: 'owner-1' }, TS);
    approvePost(sqlite, { postId: december.id, actorUserId: 'owner-1' }, TS);
    schedulePost(sqlite, { postId: december.id, actorUserId: 'owner-1', scheduledAt: '2026-11-30T18:30:00.000Z' }, TS);

    assert.equal(jakartaDate('2026-11-30T16:00:00.000Z'), '2026-11-30');
    assert.equal(jakartaDate('2026-11-30T18:30:00.000Z'), '2026-12-01');
    assert.deepEqual(
      calendarMonth(sqlite, '2026-11')
        .find((day) => day.date === '2026-11-30')
        ?.posts.map((post) => post.id),
      [november.id],
    );
    assert.deepEqual(
      calendarMonth(sqlite, '2026-12')
        .find((day) => day.date === '2026-12-01')
        ?.posts.map((post) => post.id),
      [december.id],
    );
  } finally {
    cleanup();
  }
});

test('a reminder fires once for a due post and not at all for a cancelled one', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const due = draft('Due');
    submitForReview(sqlite, { postId: due.id, actorUserId: 'owner-1' }, TS);
    approvePost(sqlite, { postId: due.id, actorUserId: 'owner-1' }, TS);
    schedulePost(sqlite, { postId: due.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);

    const cancelled = draft('Batal');
    submitForReview(sqlite, { postId: cancelled.id, actorUserId: 'owner-1' }, TS);
    approvePost(sqlite, { postId: cancelled.id, actorUserId: 'owner-1' }, TS);
    schedulePost(sqlite, { postId: cancelled.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:10:00.000Z' }, TS);
    cancelPost(sqlite, { postId: cancelled.id, actorUserId: 'owner-1', note: 'batal' }, TS);

    const sent: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => sent.push(alert) });
    const now = new Date('2026-12-20T01:30:00.000Z');
    const handlers = { [postReminderJobKey()]: createPostReminderHandler(sqlite, notifications, { now: () => now }) };

    assert.deepEqual(runDueJobs(sqlite, { now, handlers }), { ran: 1, failed: 0 });
    assert.deepEqual(
      sent.map((alert) => alert.conditionKey),
      [due.id],
    );

    withTx(sqlite, (tx) => {
      tx.sqlite.prepare("UPDATE core_jobs SET status = 'pending', run_at = ?").run(now.toISOString());
    });
    assert.deepEqual(runDueJobs(sqlite, { now, handlers }), { ran: 1, failed: 0 });
    assert.equal(sent.length, 1);
  } finally {
    cleanup();
  }
});

test('a duplicate is a draft copy of the content and media, never of the published state', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    sqlite
      .prepare(
        `INSERT INTO core_files (id, module_id, path, filename, mime_type, size, checksum, created_at)
         VALUES ('f1', 'content', '2026/12/x', 'foto.jpg', 'image/jpeg', 10, 'abc', ?)`,
      )
      .run(TS.toISOString());
    sqlite
      .prepare('INSERT INTO cnt_assets (id, file_id, kind, tags, alt_text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('a1', 'f1', 'image', 'promo', 'Foto', 'owner-1', TS.toISOString());

    const post = draft('Asli');
    sqlite.prepare('UPDATE cnt_posts SET asset_id = ? WHERE id = ?').run('a1', post.id);
    sqlite.prepare('INSERT INTO cnt_post_hashtags (post_id, tag) VALUES (?, ?)').run(post.id, 'promo');
    sqlite
      .prepare(
        "UPDATE cnt_posts SET status = 'published', published_at = ?, provider_post_id = 'p1', public_url = 'https://x/1' WHERE id = ?",
      )
      .run(TS.toISOString(), post.id);

    const copy = duplicatePost(sqlite, { postId: post.id, actorUserId: 'staff-1' }, TS);
    assert.equal(copy.ok, true, copy.ok ? '' : copy.message);
    if (!copy.ok) return;
    assert.equal(copy.data.post.status, 'draft');
    assert.equal(copy.data.post.asset_id, 'a1');
    assert.equal(copy.data.post.caption, 'Asli');
    assert.equal(copy.data.post.published_at, null);
    assert.equal(copy.data.post.provider_post_id, null);
    assert.equal(copy.data.post.public_url, null);
    assert.deepEqual(postHashtags(sqlite, copy.data.post.id), ['promo']);
  } finally {
    cleanup();
  }
});

test('the base ships no publishing route and claims no publishing event', () => {
  assert.equal(existsSync(join(ROOT, 'src/app/api/content')), false);
  assert.deepEqual(manifest.eventsProduced, ['content.post.scheduled']);
  assert.equal(manifest.portsConsumed.includes('HttpPort'), false);
  assert.equal(manifest.jobs.every((job) => job.kind === 'post.reminder'), true);
});
