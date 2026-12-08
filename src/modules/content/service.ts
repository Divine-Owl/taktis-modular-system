import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { eventBus } from '@/core/events/event-bus';
import { cntCampaigns, cntPosts } from './schema';

export const ContentService = {
  listPosts() {
    return db.select().from(cntPosts).all();
  },

  createCampaign(input: { name: string; objective: string }) {
    const row = {
      id: `cmp_${Date.now()}`,
      name: input.name,
      objective: input.objective,
      createdAt: new Date(),
    };
    db.insert(cntCampaigns).values(row).run();
    return row;
  },

  async createPost(input: {
    campaignId?: string;
    platform: string;
    title: string;
    caption?: string;
    scheduledFor?: string;
  }) {
    const id = `pst_${Date.now()}`;
    const status = input.scheduledFor ? 'scheduled' : 'draft';
    const row = {
      id,
      campaignId: input.campaignId ?? null,
      platform: input.platform,
      title: input.title,
      caption: input.caption ?? '',
      status,
      scheduledFor: input.scheduledFor ?? null,
      createdAt: new Date(),
    };
    db.insert(cntPosts).values(row).run();

    if (input.scheduledFor) {
      await eventBus.emit('content.post.scheduled', {
        postId: id,
        platform: input.platform,
        title: input.title,
        scheduledFor: input.scheduledFor,
      });
    }

    return row;
  },

  markPublished(postId: string) {
    db.update(cntPosts)
      .set({ status: 'published' })
      .where(eq(cntPosts.id, postId))
      .run();
    return { postId, status: 'published' };
  },
};
