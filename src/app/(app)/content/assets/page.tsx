import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { createFilePort } from '@/core/files/files';
import { contentAccess } from '@/modules/content/access';
import { assetTags, deleteAsset, ingestAsset, listAssets } from '@/modules/content/assets';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function store(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content/assets?error=login%20required');

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    redirect('/content/assets?error=file%20wajib%20diisi');
  }
  const result = ingestAsset(
    db,
    createFilePort(db),
    {
      filename: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
      tags: String(formData.get('tags') ?? ''),
      altText: String(formData.get('altText') ?? ''),
      actorUserId: session.id,
    },
    new Date(),
  );
  revalidatePath('/content/assets');
  if (!result.ok) {
    redirect(`/content/assets?error=${encodeURIComponent(result.message ?? 'aset gagal diunggah')}`);
  }
  redirect('/content/assets');
}

async function remove(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content/assets?error=login%20required');

  const result = deleteAsset(db, { assetId: String(formData.get('assetId') ?? ''), actorUserId: session.id }, new Date());
  revalidatePath('/content/assets');
  if (!result.ok) {
    redirect(`/content/assets?error=${encodeURIComponent(result.message ?? 'aset gagal dihapus')}`);
  }
  redirect('/content/assets');
}

export default async function AssetsPage({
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
        <h1 className="text-xl font-semibold text-slate-900">Aset</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const assets = listAssets(db);
  const usage = db.prepare('SELECT COUNT(*) AS n FROM cnt_posts WHERE asset_id = ?');

  return (
    <section className="max-w-3xl space-y-6">
      <header>
        <p className="text-sm text-slate-500">
          <Link href="/content" className="underline">
            Konten
          </Link>{' '}
          / Aset
        </p>
        <h1 className="text-xl font-semibold text-slate-900">Aset</h1>
        <p className="mt-1 text-sm text-slate-600">Gambar dan video, maksimal 10 MB, dipakai ulang oleh banyak post.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{params.error}</p>
      ) : null}

      <form action={store} className="space-y-3 rounded border border-slate-200 bg-white p-4">
        <label className="block text-sm">
          <span className="text-slate-700">Berkas (png, jpeg, webp, mp4, webm, mov)</span>
          <input name="file" type="file" required className="mt-1 w-full text-sm" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Tag (pisah koma atau spasi)</span>
          <input name="tags" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" placeholder="produk promo" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Alt text</span>
          <input name="altText" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Unggah
        </button>
      </form>

      <section className="rounded border border-slate-200 bg-white">
        <header className="border-b border-slate-100 px-3 py-2">
          <h2 className="text-sm font-medium text-slate-900">Pustaka aset</h2>
        </header>
        {assets.length === 0 ? (
          <p className="px-3 py-4 text-sm text-slate-500">Belum ada aset.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {assets.map((asset) => {
              const used = (usage.get(asset.id) as { n: number }).n;
              return (
                <li key={asset.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">
                      {asset.kind === 'image' ? 'Gambar' : 'Video'} · {asset.alt_text || '(tanpa alt)'}
                    </p>
                    <p className="text-xs text-slate-500">
                      {assetTags(asset).join(', ') || 'tanpa tag'} · dipakai {used} post
                    </p>
                  </div>
                  <form action={remove}>
                    <input type="hidden" name="assetId" value={asset.id} />
                    <button type="submit" className="rounded border border-slate-300 px-3 py-1 text-xs text-slate-700">
                      Hapus
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
