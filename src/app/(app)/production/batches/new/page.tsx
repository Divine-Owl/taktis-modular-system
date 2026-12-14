import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { productionAccess } from '@/modules/production/access';
import { createBatch } from '@/modules/production/batches';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/production/batches/new?error=login%20required');

  const result = createBatch(
    db,
    {
      productId: String(formData.get('productId') ?? ''),
      targetQty: Number(formData.get('targetQty') ?? 0),
      dueDate: String(formData.get('dueDate') ?? '') || null,
      assigneeUserId: String(formData.get('assigneeUserId') ?? '') || null,
      note: String(formData.get('note') ?? '') || null,
      actorUserId: session.id,
    },
    new Date(),
  );
  revalidatePath('/production');
  if (!result.ok) {
    redirect(`/production/batches/new?error=${encodeURIComponent(result.message ?? 'batch gagal dibuat')}`);
  }
  redirect(`/production/batches/${result.data.batch.id}`);
}

export default async function NewBatchPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('production');
  const params = await searchParams;
  const db = getDatabase();
  const products = db
    .prepare(
      `SELECT p.id, p.name, p.sku
       FROM core_products p
       JOIN prod_boms b ON b.product_id = p.id AND b.active = 1
       WHERE p.active = 1
       ORDER BY p.name`,
    )
    .all() as Array<{ id: string; name: string; sku: string }>;
  const users = db.prepare('SELECT id, name FROM core_users WHERE active = 1 ORDER BY name').all() as Array<{
    id: string;
    name: string;
  }>;

  return (
    <section className="max-w-xl space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Batch Baru</h1>
        <p className="mt-1 text-sm text-slate-600">Batch memakai BOM aktif produk. Material disalin saat simpan.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{params.error}</p>
      ) : null}

      {products.length === 0 ? (
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">
          Belum ada produk dengan BOM aktif. Buat BOM dulu di halaman Bill of materials.
        </p>
      ) : (
        <form action={submit} className="space-y-4 rounded border border-slate-200 bg-white p-4">
          <label className="block text-sm">
            <span className="text-slate-700">Produk</span>
            <select name="productId" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
              <option value="">Pilih produk</option>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.sku} · {product.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Target jumlah</span>
            <input
              name="targetQty"
              type="number"
              min="0.001"
              step="any"
              required
              className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Jatuh tempo</span>
            <input name="dueDate" type="date" className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Penanggung jawab</span>
            <select name="assigneeUserId" className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
              <option value="">Belum ditentukan</option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-slate-700">Catatan</span>
            <textarea name="note" rows={2} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Simpan batch
          </button>
        </form>
      )}
    </section>
  );
}
