import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const cntCampaigns = sqliteTable('cnt_campaigns', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  objective: text('objective').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const cntPosts = sqliteTable('cnt_posts', {
  id: text('id').primaryKey(),
  campaignId: text('campaign_id').references(() => cntCampaigns.id),
  platform: text('platform').notNull(), // 'instagram' | 'tiktok' | 'whatsapp' | 'youtube'
  title: text('title').notNull(),
  caption: text('caption').notNull().default(''),
  status: text('status').notNull().default('draft'), // 'draft' | 'scheduled' | 'published'
  scheduledFor: text('scheduled_for'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
