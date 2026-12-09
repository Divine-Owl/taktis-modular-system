import type { PostStatus } from './schema';

export const STATUS_LABEL: Record<PostStatus, string> = {
  draft: 'Draft',
  review: 'Review',
  approved: 'Disetujui',
  scheduled: 'Terjadwal',
  published: 'Terbit',
  failed: 'Gagal',
  cancelled: 'Dibatalkan',
};

export const PLATFORM_LABEL: Record<string, string> = {
  instagram: 'Instagram',
  tiktok: 'TikTok',
  telegram: 'Telegram',
};
