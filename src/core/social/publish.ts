import { createHash } from 'node:crypto';
import { fail, ok, type PortResult } from '../ports/result';

export const SOCIAL_PLATFORMS = ['instagram', 'tiktok', 'telegram'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export interface SocialPublishInput {
  platform: SocialPlatform | string;
  caption: string;
  assetFileId?: string | null;
}

export interface SocialPublishOutput {
  providerPostId: string;
  publicUrl: string;
}

/** CT-05: one adapter per provider. The module never talks to a provider SDK. */
export interface SocialAdapter {
  publish(input: SocialPublishInput): PortResult<SocialPublishOutput>;
}

export interface SocialAdapterOptions {
  baseUrl?: string;
}

/**
 * The local adapter: deterministic ids, no network call. A real provider
 * adapter replaces this file and keeps the same interface.
 */
export function createSocialAdapter(options: SocialAdapterOptions = {}): SocialAdapter {
  const base = options.baseUrl ?? 'https://social.local';
  return {
    publish(input) {
      if (!(SOCIAL_PLATFORMS as readonly string[]).includes(input.platform)) {
        return fail('conflict', `unknown platform ${input.platform}`);
      }
      if (input.caption.trim() === '') return fail('conflict', 'a post needs a caption');
      const digest = createHash('sha256')
        .update(`${input.platform}:${input.caption}:${input.assetFileId ?? ''}`)
        .digest('hex')
        .slice(0, 20);
      return ok({
        providerPostId: `post_${digest}`,
        publicUrl: `${base}/${input.platform}/${digest}`,
      });
    },
  };
}
