import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { hasAddon } from '@/core/license/license';
import { createSocialAdapter } from '@/core/social/publish';
import { contentAccess } from '@/modules/content/access';
import { approvePost, cancelPost, rejectPost, schedulePost, submitForReview } from '@/modules/content/approval';
import { duplicatePost } from '@/modules/content/duplicate';
import { PLATFORM_LABEL, STATUS_LABEL } from '@/modules/content/labels';
import { campaignById, postById, postHashtags, updatePost } from '@/modules/content/posts';
import { publishPost } from '@/modules/content/publish';
import { PLATFORMS } from '@/modules/content/schema';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function jakartaIso(value: string): string | null {
  if (value.trim() === '') return null;
  const parsed = new Date(`${value}:00+07:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function jakartaInput(iso: string | null): string {
  if (!iso) return '';
  return new Date(new Date(iso).getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

async function act(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content?error=login%20required');

  const postId = String(formData.get('postId') ?? '');
  const intent = String(formData.get('intent') ?? '');
  let result: { ok: boolean; message?: string } = { ok: false, message: 'unknown action' };

  if (intent === 'edit') {
    result = updatePost(
      db,
      {
        postId,
        caption: String(formData.get('caption') ?? ''),
        platform: String(formData.get('platform') ?? ''),
        title: String(formData.get('title') ?? ''),
        hashtags: String(formData.get('hashtags') ?? ''),
        scheduledAt: jakartaIso(String(formData.get('scheduledAt') ?? '')),
        actorUserId: session.id,
      },
      new Date(),
    );
  } else if (intent === 'submit') {
    result = submitForReview(db, { postId, actorUserId: session.id }, new Date());
  } else if (intent === 'approve') {
    result = approvePost(db, { postId, actorUserId: session.id }, new Date());
  } else if (intent === 'reject') {
    result = rejectPost(db, { postId, actorUserId: session.id, note: String(formData.get('note') ?? '') }, new Date());
  } else if (intent === 'schedule') {
    result = schedulePost(
      db,
      { postId, actorUserId: session.id, scheduledAt: jakartaIso(String(formData.get('scheduledAt') ?? '')) },
      new Date(),
    );
  } else if (intent === 'cancel') {
    result = cancelPost(db, { postId, actorUserId: session.id, note: String(formData.get('note') ?? '') }, new Date());
  } else if (intent === 'publish') {
    result = publishPost(
      db,
      { adapter: createSocialAdapter() },
      { postId, actorUserId: session.id },
      new Date(),
    );
  } else if (intent === 'duplicate') {
    const copy = duplicatePost(db, { postId, actorUserId: session.id }, new Date());
    revalidatePath('/content');
    if (!copy.ok) {
      redirect(`/content/posts/${postId}?error=${encodeURIComponent(copy.message ?? 'post gagal diduplikasi')}`);
    }
    redirect(`/content/posts/${copy.data.post.id}`);
  }

  revalidatePath(`/content/posts/${postId}`);
  revalidatePath('/content');
  revalidatePath('/content/calendar');
  if (!result.ok) {
    redirect(`/content/posts/${postId}?error=${encodeURIComponent(result.message ?? 'aksi gagal')}`);
  }
  redirect(`/content/posts/${postId}`);
}

export default async function PostPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('content');
  const { id } = await params;
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = contentAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Post</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const post = postById(db, id);
  if (!post) notFound();
  const campaign = post.campaign_id ? campaignById(db, post.campaign_id) : null;
  const tags = postHashtags(db, post.id);
  const editable = post.status === 'draft' || post.status === 'review';
  const canCancel = ['draft', 'review', 'approved', 'scheduled'].includes(post.status);

  return (
    <section className="max-w-3xl space-y-6">
      <header>
        <p className="text-sm text-slate-500">
          <Link href="/content" className="underline">
            Konten
          </Link>{' '}
          / {post.title || 'Post'}
        </p>
        <h1 className="text-xl font-semibold text-slate-900">{post.title || post.caption.slice(0, 80)}</h1>
        <p className="mt-1 text-sm text-slate-600">
          {PLATFORM_LABEL[post.platform] ?? post.platform} · {STATUS_LABEL[post.status]}
          {campaign ? ` · ${campaign.name}` : ''}
          {post.scheduled_at ? ` · ${post.scheduled_at}` : ''}
        </p>
        {post.review_note ? (
          <p className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800">
            Catatan review: {post.review_note}
          </p>
        ) : null}
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}

      <article className="rounded border border-slate-200 bg-white p-4">
        <p className="whitespace-pre-wrap text-sm text-slate-800">{post.caption}</p>
        {tags.length > 0 ? <p className="mt-3 text-sm text-slate-500">{tags.map((tag) => `#${tag}`).join(' ')}</p> : null}
      </article>

      {editable ? (
        <form action={act} className="space-y-4 rounded border border-slate-200 bg-white p-4">
          <input type="hidden" name="postId" value={post.id} />
          <input type="hidden" name="intent" value="edit" />
          <h2 className="text-sm font-medium text-slate-900">Edit draft</h2>
          <label className="block text-sm">
            <span className="text-slate-700">Platform</span>
            <select name="platform" defaultValue={post.platform} className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
              {PLATFORMS.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Judul internal</span>
            <input name="title" defaultValue={post.title} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Caption</span>
            <textarea
              name="caption"
              rows={5}
              defaultValue={post.caption}
              required
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Hashtag</span>
            <input
              name="hashtags"
              defaultValue={tags.map((tag) => `#${tag}`).join(' ')}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Usulan jadwal Asia/Jakarta</span>
            <input
              name="scheduledAt"
              type="datetime-local"
              defaultValue={jakartaInput(post.scheduled_at)}
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
            />
          </label>
          <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Simpan perubahan
          </button>
        </form>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {post.status === 'draft' ? (
          <form action={act}>
            <input type="hidden" name="postId" value={post.id} />
            <input type="hidden" name="intent" value="submit" />
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Ajukan review
            </button>
          </form>
        ) : null}

        {post.status === 'review' ? (
          <>
            <form action={act}>
              <input type="hidden" name="postId" value={post.id} />
              <input type="hidden" name="intent" value="approve" />
              <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
                Setujui
              </button>
            </form>
            <form action={act} className="flex items-end gap-2">
              <input type="hidden" name="postId" value={post.id} />
              <input type="hidden" name="intent" value="reject" />
              <input name="note" required placeholder="Catatan penolakan" className="rounded border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="rounded border border-red-300 px-3 py-2 text-sm text-red-700">
                Tolak
              </button>
            </form>
          </>
        ) : null}

        {post.status === 'approved' ? (
          <form action={act} className="flex items-end gap-2">
            <input type="hidden" name="postId" value={post.id} />
            <input type="hidden" name="intent" value="schedule" />
            <label className="text-sm">
              <span className="text-slate-700">Jadwal Asia/Jakarta</span>
              <input
                name="scheduledAt"
                type="datetime-local"
                required
                defaultValue={jakartaInput(post.scheduled_at)}
                className="mt-1 block rounded border border-slate-300 px-3 py-2"
              />
            </label>
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Jadwalkan
            </button>
          </form>
        ) : null}

        {post.status === 'approved' && hasAddon('CT-05') ? (
          <form action={act}>
            <input type="hidden" name="postId" value={post.id} />
            <input type="hidden" name="intent" value="publish" />
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Publikasikan
            </button>
          </form>
        ) : null}

        <form action={act}>
          <input type="hidden" name="postId" value={post.id} />
          <input type="hidden" name="intent" value="duplicate" />
          <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Duplikat
          </button>
        </form>

        {canCancel ? (
          <form action={act} className="flex items-end gap-2">
            <input type="hidden" name="postId" value={post.id} />
            <input type="hidden" name="intent" value="cancel" />
            <input name="note" placeholder="Alasan batal" className="rounded border border-slate-300 px-3 py-2 text-sm" />
            <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
              Batalkan
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}
