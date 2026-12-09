export const PLATFORMS = ['instagram', 'tiktok', 'telegram'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const POST_STATUSES = [
  'draft',
  'review',
  'approved',
  'scheduled',
  'published',
  'failed',
  'cancelled',
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export type CampaignStatus = 'planned' | 'active' | 'done' | 'cancelled';
export type AssetKind = 'image' | 'video';

export interface CampaignRow {
  id: string;
  name: string;
  objective: string;
  start_date: string | null;
  end_date: string | null;
  status: CampaignStatus;
  product_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AssetRow {
  id: string;
  file_id: string;
  kind: AssetKind;
  tags: string;
  alt_text: string;
  created_by: string;
  created_at: string;
}

export interface PostRow {
  id: string;
  campaign_id: string | null;
  title: string;
  caption: string;
  platform: Platform;
  status: PostStatus;
  scheduled_at: string | null;
  asset_id: string | null;
  review_note: string | null;
  provider_post_id: string | null;
  /** Present only when the publish add-on migration has run. */
  publish_attempts?: number;
  public_url: string | null;
  failure_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  published_at: string | null;
}

export interface HashtagRow {
  post_id: string;
  tag: string;
}
