import type Database from 'better-sqlite3';
import { aiConfigFromEnv, type AiConfig } from '../../core/ai/ai';
import { hasAddon } from '../../core/license/license';
import type { AiPort } from '../../core/ports/ai';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { createPost, type PostInput } from './posts';
import { PLATFORMS, type Platform, type PostRow } from './schema';

export const CAPTION_COUNT = 3;
export const MAX_CAPTION_COUNT = 5;
export const CAPTION_ADDON = 'CT-08';

export interface CaptionDeps {
  ai: AiPort;
}

export interface CaptionInput {
  brief: string;
  platform: Platform | string;
  actorUserId: string;
  count?: number;
  hashtags?: string[] | string | null;
}

export interface CaptionResult {
  posts: PostRow[];
  tokensIn: number;
  tokensOut: number;
}

/** The AI button appears only when the add-on is licensed and the gateway is on. */
export function captionsAvailable(addonLicensed: boolean, config: AiConfig = aiConfigFromEnv()): boolean {
  return addonLicensed && config.enabled;
}

function promptFor(brief: string, platform: string, count: number): string {
  return [
    `Tulis ${count} draf caption ${platform} dalam Bahasa Indonesia untuk usaha kecil.`,
    'Satu caption per baris, tanpa nomor, tanpa tanda kutip, maksimal dua kalimat.',
    'Jangan mengarang harga, stok, atau status pesanan.',
    `Brief: ${brief.trim()}`,
  ].join('\n');
}

export function parseCaptions(text: string, count: number): string[] {
  const seen = new Set<string>();
  const captions: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s*/, '').trim();
    if (line === '' || seen.has(line)) continue;
    seen.add(line);
    captions.push(line);
    if (captions.length === count) break;
  }
  return captions;
}

/**
 * CT-08: three caption drafts from a brief. Captions always land as drafts;
 * this function never approves, schedules, or publishes. The AI gateway stays
 * off unless CR-14 is configured, so a disabled gateway returns its typed
 * reason and writes nothing.
 */
export async function generateCaptions(
  sqlite: Database.Database,
  deps: CaptionDeps,
  input: CaptionInput,
  now = new Date(),
): Promise<PortResult<CaptionResult>> {
  if (!hasAddon(CAPTION_ADDON)) return fail('unavailable', 'AI captions add-on is not licensed');
  if (input.brief.trim() === '') return fail('conflict', 'a brief is required');
  if (!(PLATFORMS as readonly string[]).includes(input.platform)) {
    return fail('conflict', `unknown platform ${input.platform}`);
  }
  const count = input.count ?? CAPTION_COUNT;
  if (!Number.isInteger(count) || count < 1 || count > MAX_CAPTION_COUNT) {
    return fail('conflict', `count must be between 1 and ${MAX_CAPTION_COUNT}`);
  }

  const completion = await deps.ai.complete({
    moduleId: 'content',
    prompt: promptFor(input.brief, input.platform, count),
    maxTokens: 600,
  });
  if (!completion.ok) return completion as PortResult<never>;

  const captions = parseCaptions(completion.data.text, count);
  if (captions.length < count) {
    return fail('unavailable', `the provider returned ${captions.length} captions, need ${count}`);
  }

  const posts: PostRow[] = [];
  for (const caption of captions) {
    const created = createPost(
      sqlite,
      {
        caption,
        platform: input.platform,
        hashtags: input.hashtags ?? null,
        actorUserId: input.actorUserId,
      } satisfies PostInput,
      now,
    );
    if (!created.ok) return created as PortResult<never>;
    posts.push(created.data.post);
  }

  return ok({ posts, tokensIn: completion.data.tokensIn, tokensOut: completion.data.tokensOut });
}
