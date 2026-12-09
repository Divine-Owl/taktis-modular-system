import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { hasAddon } from '../../core/license/license';
import type { NotificationPort } from '../../core/ports/notification';
import { ok, fail, type PortResult } from '../../core/ports/result';
import type { SocialAdapter } from '../../core/social/publish';
import { postById } from './posts';
import type { PostRow } from './schema';

/** Three attempts total, then the post is dead and the owner is alerted once. */
export const MAX_PUBLISH_ATTEMPTS = 3;

export interface PublishDeps {
  adapter: SocialAdapter;
  notifications?: NotificationPort;
}

export interface PublishInput {
  postId: string;
  actorUserId: string;
}

export interface PublishResult {
  post: PostRow;
  published: boolean;
  failed: boolean;
  attempts: number;
  providerPostId: string | null;
}

/**
 * CT-05/CT-06: only an approved post publishes. Success stores the provider id
 * and public URL once; a second call returns the stored result without calling
 * the adapter again. A failure records one attempt; the third marks the post
 * failed and alerts the owner once.
 */
export function publishPost(
  sqlite: Database.Database,
  deps: PublishDeps,
  input: PublishInput,
  now = new Date(),
): PortResult<PublishResult> {
  if (!hasAddon('CT-05')) return fail('unavailable', 'publishing add-on is not licensed');

  const post = postById(sqlite, input.postId);
  if (!post) return fail('conflict', 'post not found');
  if (post.status === 'published') {
    return ok({
      post,
      published: false,
      failed: false,
      attempts: post.publish_attempts ?? 0,
      providerPostId: post.provider_post_id,
    });
  }
  if (post.status !== 'approved') return fail('conflict', `only an approved post can publish, not ${post.status}`);

  const attempt = (post.publish_attempts ?? 0) + 1;
  if (attempt > MAX_PUBLISH_ATTEMPTS) return fail('conflict', 'publish attempts are exhausted');

  const result = deps.adapter.publish({
    platform: post.platform,
    caption: post.caption,
    assetFileId: post.asset_id,
  });
  const ts = now.toISOString();

  return withTx(sqlite, (tx) => {
    if (!result.ok) {
      const dead = attempt >= MAX_PUBLISH_ATTEMPTS;
      const message = result.message ?? 'publish failed';
      tx.sqlite
        .prepare(
          `INSERT INTO cnt_publish_attempts (id, post_id, attempt, status, error, created_at)
           VALUES (?, ?, ?, 'failed', ?, ?)`,
        )
        .run(randomUUID(), post.id, attempt, message, ts);
      tx.sqlite
        .prepare('UPDATE cnt_posts SET publish_attempts = ?, failure_reason = ?, status = ?, updated_at = ? WHERE id = ?')
        .run(attempt, message, dead ? 'failed' : 'approved', ts, post.id);

      appendAudit(
        tx,
        {
          moduleId: 'content',
          actorUserId: input.actorUserId,
          action: 'content.post.publish_failed',
          entityType: 'post',
          entityId: post.id,
          metadata: { attempt, message, dead },
        },
        now,
      );

      if (dead && deps.notifications) {
        deps.notifications.alert(
          {
            condition: 'post_failed',
            conditionKey: post.id,
            title: 'Publikasi konten gagal',
            body: `Post ${post.title || post.caption.slice(0, 40)} gagal setelah ${attempt} percobaan: ${message}`,
          },
          tx,
        );
      }

      return ok({
        post: postById(tx.sqlite, post.id) as PostRow,
        published: false,
        failed: true,
        attempts: attempt,
        providerPostId: null,
      });
    }

    const providerPostId = result.data.providerPostId;
    const publicUrl = result.data.publicUrl;
    tx.sqlite
      .prepare(
        `INSERT INTO cnt_publish_attempts
          (id, post_id, attempt, status, provider_post_id, public_url, created_at)
         VALUES (?, ?, ?, 'success', ?, ?, ?)`,
      )
      .run(randomUUID(), post.id, attempt, providerPostId, publicUrl, ts);
    tx.sqlite
      .prepare(
        `UPDATE cnt_posts
         SET status = 'published', publish_attempts = ?, provider_post_id = ?, public_url = ?,
             failure_reason = NULL, published_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(attempt, providerPostId, publicUrl, ts, ts, post.id);

    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.post.published',
        entityType: 'post',
        entityId: post.id,
        metadata: { attempt, providerPostId, publicUrl },
      },
      now,
    );

    return ok({
      post: postById(tx.sqlite, post.id) as PostRow,
      published: true,
      failed: false,
      attempts: attempt,
      providerPostId,
    });
  });
}

export function publishAttempts(sqlite: Database.Database, postId: string): number {
  return (
    sqlite.prepare('SELECT COUNT(*) AS n FROM cnt_publish_attempts WHERE post_id = ?').get(postId) as { n: number }
  ).n;
}
