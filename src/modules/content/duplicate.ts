import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { postById, postHashtags } from './posts';
import type { PostRow } from './schema';

/**
 * CT-10: a duplicate always starts as a fresh draft. It copies the caption, the
 * media, the platform, the campaign, the proposal time, and the hashtags, and
 * drops the approval and publishing state.
 */
export function duplicatePost(
  sqlite: Database.Database,
  input: { postId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ post: PostRow; hashtags: string[] }> {
  const source = postById(sqlite, input.postId);
  if (!source) return fail('conflict', 'post not found');

  const tags = postHashtags(sqlite, source.id);
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const id = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO cnt_posts
          (id, campaign_id, title, caption, platform, status, scheduled_at, asset_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        source.campaign_id,
        source.title,
        source.caption,
        source.platform,
        source.scheduled_at,
        source.asset_id,
        input.actorUserId,
        ts,
        ts,
      );
    for (const tag of tags) {
      tx.sqlite.prepare('INSERT INTO cnt_post_hashtags (post_id, tag) VALUES (?, ?)').run(id, tag);
    }
    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.post.duplicated',
        entityType: 'post',
        entityId: id,
        metadata: { sourcePostId: source.id, tags: tags.length },
      },
      now,
    );
    const copy = postById(tx.sqlite, id);
    if (!copy) return fail('conflict', 'post was not stored');
    return ok({ post: copy, hashtags: postHashtags(tx.sqlite, id) });
  });
}
