import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { ensurePostReminderJob } from './jobs';
import { postById } from './posts';
import type { PostRow, PostStatus } from './schema';

export const APPROVAL_TRANSITIONS: Record<PostStatus, PostStatus[]> = {
  draft: ['review'],
  review: ['approved', 'draft'],
  approved: ['scheduled'],
  scheduled: [],
  published: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: PostStatus, to: PostStatus, note?: string | null): boolean {
  if (!APPROVAL_TRANSITIONS[from].includes(to)) return false;
  if (from === 'review' && to === 'draft') return (note ?? '').trim() !== '';
  return true;
}

function transition(
  sqlite: Database.Database,
  input: { postId: string; to: PostStatus; actorUserId: string; note?: string | null; scheduledAt?: string | null },
  now: Date,
): PortResult<{ post: PostRow }> {
  const post = postById(sqlite, input.postId);
  if (!post) return fail('conflict', 'post not found');
  if (!canTransition(post.status, input.to, input.note)) {
    return fail('conflict', `illegal transition ${post.status} -> ${input.to}`);
  }

  let scheduledAt: string | null = post.scheduled_at;
  if (input.to === 'scheduled') {
    const candidate = input.scheduledAt ?? post.scheduled_at;
    if (!candidate) return fail('conflict', 'a scheduled post needs a time');
    const parsed = new Date(candidate);
    if (Number.isNaN(parsed.getTime())) return fail('conflict', 'scheduled time is invalid');
    scheduledAt = parsed.toISOString();
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const columns = ['status = ?', 'updated_at = ?'];
    const values: Array<string | null> = [input.to, ts];
    const assign = (column: string, value: string | null): void => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (input.to === 'approved') {
      assign('approved_at', ts);
      assign('review_note', null);
    }
    if (input.to === 'draft' && input.note) assign('review_note', input.note.trim());
    if (input.to === 'scheduled') assign('scheduled_at', scheduledAt);
    tx.sqlite.prepare(`UPDATE cnt_posts SET ${columns.join(', ')} WHERE id = ?`).run(...values, post.id);

    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.post.approval',
        entityType: 'post',
        entityId: post.id,
        metadata: { from: post.status, to: input.to, note: input.note ?? null },
      },
      now,
    );

    if (input.to === 'scheduled') {
      enqueueOutbox(
        tx,
        makeEnvelope({
          event: 'content.post.scheduled',
          data: { postId: post.id, platform: post.platform, scheduledAt: scheduledAt ?? ts },
          moduleId: 'content',
          actorUserId: input.actorUserId,
          eventId: randomUUID(),
          occurredAt: ts,
        }),
        'bus',
        now,
      );
      ensurePostReminderJob(tx, now);
    }

    const updated = postById(tx.sqlite, post.id);
    if (!updated) return fail('conflict', 'post was not stored');
    return ok({ post: updated });
  });
}

export function submitForReview(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ post: PostRow }> {
  return transition(sqlite, { ...input, to: 'review' }, now);
}

export function approvePost(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ post: PostRow }> {
  return transition(sqlite, { ...input, to: 'approved' }, now);
}

/** CT-04: a rejection goes back to draft and must carry a note. */
export function rejectPost(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string; note: string },
  now = new Date(),
): PortResult<{ post: PostRow }> {
  if (input.note.trim() === '') return fail('conflict', 'a rejection needs a note');
  return transition(sqlite, { postId: input.postId, actorUserId: input.actorUserId, to: 'draft', note: input.note }, now);
}

/** CT-04: only an approved post can be scheduled, with a time or its proposal. */
export function schedulePost(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string; scheduledAt?: string | null },
  now = new Date(),
): PortResult<{ post: PostRow }> {
  return transition(sqlite, { ...input, to: 'scheduled' }, now);
}

export function cancelPost(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string; note?: string | null },
  now = new Date(),
): PortResult<{ post: PostRow }> {
  const post = postById(sqlite, input.postId);
  if (!post) return fail('conflict', 'post not found');
  if (!['draft', 'review', 'approved', 'scheduled'].includes(post.status)) {
    return fail('conflict', `post is ${post.status}`);
  }
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare("UPDATE cnt_posts SET status = 'cancelled', updated_at = ? WHERE id = ?").run(ts, post.id);
    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.post.cancelled',
        entityType: 'post',
        entityId: post.id,
        metadata: { from: post.status, note: input.note ?? null },
      },
      now,
    );
    const updated = postById(tx.sqlite, post.id);
    if (!updated) return fail('conflict', 'post was not stored');
    return ok({ post: updated });
  });
}
