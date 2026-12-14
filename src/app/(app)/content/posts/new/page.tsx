import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { aiConfigFromEnv, createAiPort } from '@/core/ai/ai';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { hasAddon } from '@/core/license/license';
import { contentAccess } from '@/modules/content/access';
import { captionsAvailable, generateCaptions } from '@/modules/content/captions';
import { PLATFORMS } from '@/modules/content/schema';
import { createPost, listCampaigns } from '@/modules/content/posts';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function jakartaIso(value: string): string | null {
  if (value.trim() === '') return null;
  const parsed = new Date(`${value}:00+07:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content/posts/new?error=login%20required');

  const result = createPost(
    db,
    {
      campaignId: String(formData.get('campaignId') ?? '') || null,
      title: String(formData.get('title') ?? ''),
      caption: String(formData.get('caption') ?? ''),
      platform: String(formData.get('platform') ?? ''),
      hashtags: String(formData.get('hashtags') ?? ''),
      scheduledAt: jakartaIso(String(formData.get('scheduledAt') ?? '')),
      actorUserId: session.id,
    },
    new Date(),
  );
  revalidatePath('/content');
  revalidatePath('/content/calendar');
  if (!result.ok) {
    redirect(`/content/posts/new?error=${encodeURIComponent(result.message ?? 'post gagal dibuat')}`);
  }
  redirect(`/content/posts/${result.data.post.id}`);
}

async function generate(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content/posts/new?error=login%20required');

  const result = await generateCaptions(
    db,
    { ai: createAiPort(db, aiConfigFromEnv()) },
    {
      brief: String(formData.get('brief') ?? ''),
      platform: String(formData.get('platform') ?? ''),
      actorUserId: session.id,
    },
    new Date(),
  );
  if (!result.ok) {
    redirect(`/content/posts/new?error=${encodeURIComponent(result.message ?? 'caption gagal dibuat')}`);
  }
  revalidatePath('/content');
  redirect('/content?captions=3');
}

export default async function NewPostPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('content');
  const params = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = contentAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Post baru</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }
  const campaigns = listCampaigns(db);

  return (
    <section className="max-w-2xl space-y-6">
      <header>
        <p className="text-sm text-slate-500">
          <Link href="/content" className="underline">
            Konten
          </Link>{' '}
          / Post baru
        </p>
        <h1 className="text-xl font-semibold text-slate-900">Post baru</h1>
        <p className="mt-1 text-sm text-slate-600">Post selalu mulai sebagai draft. Jadwal hanya usulan sampai disetujui.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{params.error}</p>
      ) : null}

      {captionsAvailable(hasAddon('CT-08')) ? (
        <form action={generate} className="space-y-3 rounded border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-900">Buat 3 caption dengan AI</h2>
          <p className="text-xs text-slate-500">Hasil selalu berupa draft dan tetap butuh persetujuan.</p>
          <label className="block text-sm">
            <span className="text-slate-700">Brief singkat</span>
            <input name="brief" required placeholder="Promo diskon akhir tahun untuk kain" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Platform</span>
            <select name="platform" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
              {PLATFORMS.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Buat caption
          </button>
        </form>
      ) : null}

      <form action={submit} className="space-y-4 rounded border border-slate-200 bg-white p-4">
        <label className="block text-sm">
          <span className="text-slate-700">Kampanye (opsional)</span>
          <select name="campaignId" className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
            <option value="">Tanpa kampanye</option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Platform</span>
          <select name="platform" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
            {PLATFORMS.map((platform) => (
              <option key={platform} value={platform}>
                {platform}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Judul internal (opsional)</span>
          <input name="title" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Caption</span>
          <textarea name="caption" rows={5} required className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Hashtag (pisah koma atau spasi)</span>
          <input name="hashtags" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" placeholder="#promo #produk" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Usulan jadwal Asia/Jakarta (opsional)</span>
          <input name="scheduledAt" type="datetime-local" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Simpan draft
        </button>
      </form>
    </section>
  );
}
