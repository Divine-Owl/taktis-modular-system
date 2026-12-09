import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  approvePost,
  canTransition,
  cancelPost,
  rejectPost,
  schedulePost,
  submitForReview,
} from '@/modules/content/approval';
import { calendarMonth, calendarWeek, jakartaDate, postsForDay } from '@/modules/content/calendar';
import { createPost, postById } from '@/modules/content/posts';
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
  const draft = (caption = 'Promo') => {
    const result = createPost(handle.sqlite, { caption, platform: 'instagram', actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) throw new Error('post fixture failed');
    return result.data.post;
  };
  return { ...handle, draft };
}

function approved(sqlite: ReturnType<typeof fixture>['sqlite'], postId: string): void {
  const review = submitForReview(sqlite, { postId, actorUserId: 'owner-1' }, TS);
  assert.equal(review.ok, true, review.ok ? '' : review.message);
  const ok = approvePost(sqlite, { postId, actorUserId: 'owner-1' }, TS);
  assert.equal(ok.ok, true, ok.ok ? '' : ok.message);
}

test('only an approved post can be scheduled and scheduling emits one event', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const post = draft();
    const early = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);
    assert.equal(early.ok, false);
    if (!early.ok) assert.match(early.message ?? '', /draft -> scheduled/);

    assert.equal(submitForReview(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS).ok, true);
    const stillEarly = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);
    assert.equal(stillEarly.ok, false);
    assert.equal(postById(sqlite, post.id)?.status, 'review');

    assert.equal(approvePost(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS).ok, true);
    const scheduled = schedulePost(
      sqlite,
      { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' },
      TS,
    );
    assert.equal(scheduled.ok, true, scheduled.ok ? '' : scheduled.message);
    if (!scheduled.ok) return;
    assert.equal(scheduled.data.post.status, 'scheduled');
    assert.equal(scheduled.data.post.scheduled_at, '2026-12-20T02:00:00.000Z');
    assert.equal(scheduled.data.post.approved_at, TS.toISOString());
    assert.equal(
      (sqlite.prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'content.post.scheduled'").get() as { n: number }).n,
      1,
    );

    const again = schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS);
    assert.equal(again.ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_outbox').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('a rejection needs a note, returns to draft, and can be resubmitted', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const post = draft();
    submitForReview(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS);

    const blank = rejectPost(sqlite, { postId: post.id, actorUserId: 'owner-1', note: '   ' }, TS);
    assert.equal(blank.ok, false);
    assert.equal(postById(sqlite, post.id)?.status, 'review');

    const rejected = rejectPost(
      sqlite,
      { postId: post.id, actorUserId: 'owner-1', note: 'Ganti foto produk' },
      TS,
    );
    assert.equal(rejected.ok, true, rejected.ok ? '' : rejected.message);
    if (!rejected.ok) return;
    assert.equal(rejected.data.post.status, 'draft');
    assert.equal(rejected.data.post.review_note, 'Ganti foto produk');
    assert.equal(postById(sqlite, post.id)?.approved_at, null);

    assert.equal(submitForReview(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS).ok, true);
    const approvedResult = approvePost(sqlite, { postId: post.id, actorUserId: 'owner-1' }, TS);
    assert.equal(approvedResult.ok, true);
    if (approvedResult.ok) {
      assert.equal(approvedResult.data.post.review_note, null);
      assert.equal(approvedResult.data.post.status, 'approved');
    }
  } finally {
    cleanup();
  }
});

test('the approval matrix is exactly the documented chain', () => {
  assert.equal(canTransition('draft', 'review'), true);
  assert.equal(canTransition('draft', 'approved'), false);
  assert.equal(canTransition('review', 'approved'), true);
  assert.equal(canTransition('review', 'draft'), false);
  assert.equal(canTransition('review', 'draft', 'alasan'), true);
  assert.equal(canTransition('approved', 'scheduled'), true);
  assert.equal(canTransition('scheduled', 'published'), false);
  assert.equal(canTransition('cancelled', 'draft'), false);
});

test('Jakarta time decides the month boundary', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    assert.equal(jakartaDate('2026-11-30T18:30:00.000Z'), '2026-12-01');
    assert.equal(jakartaDate('2026-11-30T16:00:00.000Z'), '2026-11-30');

    const lateNovember = draft('Malam November');
    approved(sqlite, lateNovember.id);
    schedulePost(sqlite, { postId: lateNovember.id, actorUserId: 'owner-1', scheduledAt: '2026-11-30T16:00:00.000Z' }, TS);

    const earlyDecember = draft('Dini hari Desember');
    approved(sqlite, earlyDecember.id);
    schedulePost(sqlite, { postId: earlyDecember.id, actorUserId: 'owner-1', scheduledAt: '2026-11-30T18:30:00.000Z' }, TS);

    const november = calendarMonth(sqlite, '2026-11');
    const december = calendarMonth(sqlite, '2026-12');
    assert.equal(november.length, 30);
    assert.equal(december.length, 31);
    assert.deepEqual(
      november.find((day) => day.date === '2026-11-30')?.posts.map((post) => post.id),
      [lateNovember.id],
    );
    assert.deepEqual(
      december.find((day) => day.date === '2026-12-01')?.posts.map((post) => post.id),
      [earlyDecember.id],
    );
    assert.equal(november.flatMap((day) => day.posts).length, 1);
    assert.deepEqual(
      postsForDay(sqlite, '2026-12-01').map((post) => post.id),
      [earlyDecember.id],
    );
  } finally {
    cleanup();
  }
});

test('the week view starts on Monday and groups posts by day', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const post = draft('Kamis');
    approved(sqlite, post.id);
    schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-10T03:00:00.000Z' }, TS);

    const week = calendarWeek(sqlite, '2026-12-10');
    assert.deepEqual(
      week.map((day) => day.date),
      ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'],
    );
    assert.deepEqual(
      week.find((day) => day.date === '2026-12-10')?.posts.map((entry) => entry.id),
      [post.id],
    );
    assert.equal(week.flatMap((day) => day.posts).length, 1);
    assert.equal(calendarWeek(sqlite, '2026-12-13')[0].date, '2026-12-07');
  } finally {
    cleanup();
  }
});

test('cancelling a scheduled post keeps it out of the calendar', () => {
  const { sqlite, draft, cleanup } = fixture();
  try {
    const post = draft();
    approved(sqlite, post.id);
    schedulePost(sqlite, { postId: post.id, actorUserId: 'owner-1', scheduledAt: '2026-12-20T02:00:00.000Z' }, TS);
    const cancelled = cancelPost(sqlite, { postId: post.id, actorUserId: 'owner-1', note: 'batal' }, TS);
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) assert.equal(cancelled.data.post.status, 'cancelled');
    assert.equal(calendarMonth(sqlite, '2026-12').flatMap((day) => day.posts).length, 0);
  } finally {
    cleanup();
  }
});
