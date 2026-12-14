import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { contentAccess } from '@/modules/content/access';
import { createCampaign } from '@/modules/content/posts';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/content/campaigns/new?error=login%20required');

  const result = createCampaign(
    db,
    {
      name: String(formData.get('name') ?? ''),
      objective: String(formData.get('objective') ?? ''),
      startDate: String(formData.get('startDate') ?? '') || null,
      endDate: String(formData.get('endDate') ?? '') || null,
      productId: String(formData.get('productId') ?? '') || null,
      actorUserId: session.id,
    },
    new Date(),
  );
  revalidatePath('/content');
  if (!result.ok) {
    redirect(`/content/campaigns/new?error=${encodeURIComponent(result.message ?? 'kampanye gagal dibuat')}`);
  }
  redirect('/content');
}

export default async function NewCampaignPage({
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
        <h1 className="text-xl font-semibold text-slate-900">Kampanye baru</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }
  const products = db.prepare('SELECT id, name, sku FROM core_products WHERE active = 1 ORDER BY name').all() as Array<{
    id: string;
    name: string;
    sku: string;
  }>;

  return (
    <section className="max-w-xl space-y-6">
      <header>
        <p className="text-sm text-slate-500">
          <Link href="/content" className="underline">
            Konten
          </Link>{' '}
          / Kampanye baru
        </p>
        <h1 className="text-xl font-semibold text-slate-900">Kampanye baru</h1>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{params.error}</p>
      ) : null}

      <form action={submit} className="space-y-4 rounded border border-slate-200 bg-white p-4">
        <label className="block text-sm">
          <span className="text-slate-700">Nama</span>
          <input name="name" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm">
          <span className="text-slate-700">Tujuan</span>
          <input name="objective" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="text-slate-700">Mulai</span>
            <input name="startDate" type="date" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Selesai</span>
            <input name="endDate" type="date" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
        </div>
        <label className="block text-sm">
          <span className="text-slate-700">Produk terkait (opsional)</span>
          <select name="productId" className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
            <option value="">Tanpa produk</option>
            {products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.sku} · {product.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Simpan kampanye
        </button>
      </form>
    </section>
  );
}
