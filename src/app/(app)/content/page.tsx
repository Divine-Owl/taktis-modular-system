import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { contentAccess } from '@/modules/content/access';
import { STATUS_LABEL } from '@/modules/content/labels';
import { listCampaigns, listPosts } from '@/modules/content/posts';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

export default async function ContentPage() {
  requireModulePage('content');
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = contentAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Konten</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const campaigns = listCampaigns(db);
  const posts = listPosts(db, { limit: 50 });

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Konten</h1>
          <p className="mt-1 text-sm text-slate-600">Kampanye, persetujuan, dan kalender dalam Asia/Jakarta.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/content/calendar" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Kalender
          </Link>
          <Link href="/content/campaigns/new" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Kampanye baru
          </Link>
          <Link href="/content/assets" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Aset
          </Link>
          <Link href="/content/posts/new" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Post baru
          </Link>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded border border-slate-200 bg-white">
          <header className="border-b border-slate-100 px-3 py-2">
            <h2 className="text-sm font-medium text-slate-900">Kampanye</h2>
          </header>
          {campaigns.length === 0 ? (
            <p className="px-3 py-4 text-sm text-slate-500">Belum ada kampanye.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {campaigns.map((campaign) => (
                <li key={campaign.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="font-medium text-slate-900">{campaign.name}</span>
                  <span className="text-slate-500">
                    {campaign.status} · {campaign.postCount} post
                    {campaign.start_date ? ` · ${campaign.start_date}` : ''}
                    {campaign.end_date ? ` s/d ${campaign.end_date}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded border border-slate-200 bg-white">
          <header className="border-b border-slate-100 px-3 py-2">
            <h2 className="text-sm font-medium text-slate-900">Post terbaru</h2>
          </header>
          {posts.length === 0 ? (
            <p className="px-3 py-4 text-sm text-slate-500">Belum ada post. Mulai dengan Post baru.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {posts.map((post) => (
                <li key={post.id} className="px-3 py-2 text-sm">
                  <Link href={`/content/posts/${post.id}`} className="font-medium text-slate-900 underline">
                    {post.title || post.caption.slice(0, 60)}
                  </Link>
                  <p className="mt-1 text-xs text-slate-500">
                    {post.platform} · {STATUS_LABEL[post.status]}
                    {post.scheduled_at ? ` · ${post.scheduled_at}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}
