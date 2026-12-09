import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { PLATFORMS, type CampaignRow, type CampaignStatus, type Platform, type PostRow } from './schema';

export interface CampaignInput {
  name: string;
  objective?: string;
  startDate?: string | null;
  endDate?: string | null;
  status?: CampaignStatus;
  productId?: string | null;
  actorUserId: string;
}

export interface PostInput {
  campaignId?: string | null;
  title?: string;
  caption: string;
  platform: Platform | string;
  assetId?: string | null;
  scheduledAt?: string | null;
  hashtags?: string[] | string | null;
  actorUserId: string;
}

export interface CampaignSummary extends CampaignRow {
  postCount: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeTags(input: string[] | string | null | undefined): string[] {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : input.split(/[\s,]+/);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const tag = entry.trim().replace(/^#+/, '');
    if (tag === '' || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

export function campaignById(sqlite: Database.Database, campaignId: string): CampaignRow | null {
  return (sqlite.prepare('SELECT * FROM cnt_campaigns WHERE id = ?').get(campaignId) as CampaignRow | undefined) ?? null;
}

export function listCampaigns(sqlite: Database.Database): CampaignSummary[] {
  return sqlite
    .prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM cnt_posts p WHERE p.campaign_id = c.id) AS postCount
       FROM cnt_campaigns c
       ORDER BY c.start_date IS NULL, c.start_date, c.name`,
    )
    .all() as CampaignSummary[];
}

/** CT-01: a campaign groups posts. It has no budget field and no analytics. */
export function createCampaign(
  sqlite: Database.Database,
  input: CampaignInput,
  now = new Date(),
): PortResult<{ campaign: CampaignRow }> {
  const name = input.name.trim();
  if (name === '') return fail('conflict', 'campaign name is required');
  const status = input.status ?? 'planned';
  if (!['planned', 'active', 'done', 'cancelled'].includes(status)) return fail('conflict', `unknown status: ${status}`);

  const start = input.startDate ?? null;
  const end = input.endDate ?? null;
  for (const [label, value] of [
    ['start', start],
    ['end', end],
  ] as const) {
    if (value !== null && !DATE.test(value)) return fail('conflict', `campaign ${label} must be YYYY-MM-DD`);
  }
  if (start && end && end < start) return fail('conflict', 'campaign end is before its start');
  if (input.productId) {
    const product = sqlite.prepare('SELECT id FROM core_products WHERE id = ?').get(input.productId) as
      | { id: string }
      | undefined;
    if (!product) return fail('conflict', `unknown product: ${input.productId}`);
  }

  const ts = now.toISOString();
  const id = randomUUID();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO cnt_campaigns (id, name, objective, start_date, end_date, status, product_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, (input.objective ?? '').trim(), start, end, status, input.productId ?? null, input.actorUserId, ts, ts);
    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.campaign.created',
        entityType: 'campaign',
        entityId: id,
        metadata: { name, status },
      },
      now,
    );
    const campaign = campaignById(tx.sqlite, id);
    if (!campaign) return fail('conflict', 'campaign was not stored');
    return ok({ campaign });
  });
}

export function updateCampaignStatus(
  sqlite: Database.Database,
  input: { campaignId: string; status: CampaignStatus; actorUserId: string },
  now = new Date(),
): PortResult<{ campaign: CampaignRow }> {
  const campaign = campaignById(sqlite, input.campaignId);
  if (!campaign) return fail('conflict', 'campaign not found');
  if (!['planned', 'active', 'done', 'cancelled'].includes(input.status)) {
    return fail('conflict', `unknown status: ${input.status}`);
  }
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare('UPDATE cnt_campaigns SET status = ?, updated_at = ? WHERE id = ?').run(input.status, ts, campaign.id);
    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.campaign.status',
        entityType: 'campaign',
        entityId: campaign.id,
        metadata: { from: campaign.status, to: input.status },
      },
      now,
    );
    const updated = campaignById(tx.sqlite, campaign.id);
    if (!updated) return fail('conflict', 'campaign was not stored');
    return ok({ campaign: updated });
  });
}

export function postById(sqlite: Database.Database, postId: string): PostRow | null {
  return (sqlite.prepare('SELECT * FROM cnt_posts WHERE id = ?').get(postId) as PostRow | undefined) ?? null;
}

export function postHashtags(sqlite: Database.Database, postId: string): string[] {
  return (
    sqlite.prepare('SELECT tag FROM cnt_post_hashtags WHERE post_id = ? ORDER BY tag').all(postId) as Array<{ tag: string }>
  ).map((row) => row.tag);
}

export function campaignPosts(sqlite: Database.Database, campaignId: string): PostRow[] {
  return sqlite
    .prepare('SELECT * FROM cnt_posts WHERE campaign_id = ? ORDER BY scheduled_at IS NULL, scheduled_at, created_at')
    .all(campaignId) as PostRow[];
}

export function listPosts(
  sqlite: Database.Database,
  filter: { status?: PostRow['status']; campaignId?: string; limit?: number } = {},
): PostRow[] {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filter.status) {
    clauses.push('status = ?');
    values.push(filter.status);
  }
  if (filter.campaignId) {
    clauses.push('campaign_id = ?');
    values.push(filter.campaignId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  values.push(filter.limit ?? 200);
  return sqlite
    .prepare(`SELECT * FROM cnt_posts ${where} ORDER BY scheduled_at IS NULL, scheduled_at, created_at DESC LIMIT ?`)
    .all(...values) as PostRow[];
}

function validatePostInput(sqlite: Database.Database, input: PostInput): string | null {
  if (input.caption.trim() === '') return 'caption is required';
  if (!PLATFORMS.includes(input.platform as Platform)) return `unknown platform: ${input.platform}`;
  if (input.scheduledAt) {
    const at = new Date(input.scheduledAt);
    if (Number.isNaN(at.getTime())) return 'scheduled time is invalid';
  }
  if (input.campaignId && !campaignById(sqlite, input.campaignId)) return `unknown campaign: ${input.campaignId}`;
  if (input.assetId) {
    const asset = sqlite.prepare('SELECT id FROM cnt_assets WHERE id = ?').get(input.assetId) as { id: string } | undefined;
    if (!asset) return `unknown asset: ${input.assetId}`;
  }
  return null;
}

/**
 * CT-02: a post needs a caption and a known platform. Media and schedule are
 * optional; a draft without a time is valid. New posts always start as draft.
 */
export function createPost(
  sqlite: Database.Database,
  input: PostInput,
  now = new Date(),
): PortResult<{ post: PostRow; hashtags: string[] }> {
  const problem = validatePostInput(sqlite, input);
  if (problem) return fail('conflict', problem);

  const ts = now.toISOString();
  const id = randomUUID();
  const tags = normalizeTags(input.hashtags);
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO cnt_posts
          (id, campaign_id, title, caption, platform, status, scheduled_at, asset_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.campaignId ?? null,
        (input.title ?? '').trim(),
        input.caption.trim(),
        input.platform,
        input.scheduledAt ? new Date(input.scheduledAt).toISOString() : null,
        input.assetId ?? null,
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
        action: 'content.post.created',
        entityType: 'post',
        entityId: id,
        metadata: { platform: input.platform, hasSchedule: Boolean(input.scheduledAt) },
      },
      now,
    );
    const post = postById(tx.sqlite, id);
    if (!post) return fail('conflict', 'post was not stored');
    return ok({ post, hashtags: postHashtags(tx.sqlite, id) });
  });
}

export interface PostPatch {
  title?: string;
  caption?: string;
  platform?: Platform | string;
  campaignId?: string | null;
  assetId?: string | null;
  scheduledAt?: string | null;
  hashtags?: string[] | string | null;
}

export function updatePost(
  sqlite: Database.Database,
  input: { postId: string } & PostPatch & { actorUserId: string },
  now = new Date(),
): PortResult<{ post: PostRow; hashtags: string[] }> {
  const post = postById(sqlite, input.postId);
  if (!post) return fail('conflict', 'post not found');
  if (post.status !== 'draft' && post.status !== 'review') {
    return fail('conflict', `post is ${post.status}`);
  }
  if (input.caption !== undefined && input.caption.trim() === '') return fail('conflict', 'caption is required');
  if (input.platform !== undefined && !PLATFORMS.includes(input.platform as Platform)) {
    return fail('conflict', `unknown platform: ${input.platform}`);
  }
  if (input.campaignId && !campaignById(sqlite, input.campaignId)) {
    return fail('conflict', `unknown campaign: ${input.campaignId}`);
  }
  if (input.assetId) {
    const asset = sqlite.prepare('SELECT id FROM cnt_assets WHERE id = ?').get(input.assetId) as { id: string } | undefined;
    if (!asset) return fail('conflict', `unknown asset: ${input.assetId}`);
  }

  const ts = now.toISOString();
  const columns: string[] = ['updated_at = ?'];
  const values: Array<string | null> = [ts];
  const assign = (column: string, value: string | null): void => {
    columns.push(`${column} = ?`);
    values.push(value);
  };
  if (input.title !== undefined) assign('title', input.title.trim());
  if (input.caption !== undefined) assign('caption', input.caption.trim());
  if (input.platform !== undefined) assign('platform', input.platform);
  if (input.campaignId !== undefined) assign('campaign_id', input.campaignId);
  if (input.assetId !== undefined) assign('asset_id', input.assetId);
  if (input.scheduledAt !== undefined) {
    assign('scheduled_at', input.scheduledAt === null ? null : new Date(input.scheduledAt).toISOString());
  }

  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare(`UPDATE cnt_posts SET ${columns.join(', ')} WHERE id = ?`).run(...values, post.id);
    if (input.hashtags !== undefined) {
      tx.sqlite.prepare('DELETE FROM cnt_post_hashtags WHERE post_id = ?').run(post.id);
      for (const tag of normalizeTags(input.hashtags)) {
        tx.sqlite.prepare('INSERT INTO cnt_post_hashtags (post_id, tag) VALUES (?, ?)').run(post.id, tag);
      }
    }
    appendAudit(
      tx,
      {
        moduleId: 'content',
        actorUserId: input.actorUserId,
        action: 'content.post.updated',
        entityType: 'post',
        entityId: post.id,
        metadata: { status: post.status },
      },
      now,
    );
    const updated = postById(tx.sqlite, post.id);
    if (!updated) return fail('conflict', 'post was not stored');
    return ok({ post: updated, hashtags: postHashtags(tx.sqlite, post.id) });
  });
}
