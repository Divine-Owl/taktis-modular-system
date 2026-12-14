import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { writeGuard } from '@/core/license/guard';
import { productionAccess } from '@/modules/production/access';
import { activeBom, bomHistory, bomLines, saveBom } from '@/modules/production/bom';
import { requireModulePage } from '@/core/modules/guard';
import { BomLinesEditor } from './BomLinesEditor';

export const dynamic = 'force-dynamic';

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/login');
  const access = productionAccess(session.role);
  if (!access.ok) redirect(`/production/boms?error=${encodeURIComponent(access.message)}`);
  const writable = writeGuard();
  if (!writable.ok) redirect(`/production/boms?error=${encodeURIComponent(writable.message)}`);
  const productId = String(formData.get('productId') ?? '');
  const skuByLine = String(formData.get('lines') ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const lines: Array<{ componentProductId: string; qty: number; scrapBp?: number; unit?: string }> = [];
  for (const [offset, line] of skuByLine.entries()) {
    const [sku, qtyRaw, scrapRaw, unitRaw] = line.split(',').map((cell) => cell.trim());
    const component = db.prepare('SELECT id FROM core_products WHERE sku = ? AND active = 1').get(sku ?? '') as
      | { id: string }
      | undefined;
    if (!component) {
      redirect(`/production/boms?error=${encodeURIComponent(`baris ${offset + 1}: SKU tidak dikenal ${sku ?? ''}`)}`);
    }
    lines.push({
      componentProductId: component.id,
      qty: Number(qtyRaw ?? 0),
      ...(scrapRaw ? { scrapBp: Number(scrapRaw) } : {}),
      ...(unitRaw ? { unit: unitRaw } : {}),
    });
  }

  const result = saveBom(
    db,
    { productId, lines, yieldNote: String(formData.get('yieldNote') ?? '') || null },
    new Date(),
  );
  revalidatePath('/production/boms');
  if (!result.ok) {
    redirect(`/production/boms?error=${encodeURIComponent(result.message ?? 'BOM gagal disimpan')}`);
  }
  redirect(`/production/boms?saved=1`);
}

export default async function BomsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; product?: string }>;
}) {
  requireModulePage('production');
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = productionAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Bill of materials</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const products = db
    .prepare('SELECT id, name, sku, unit FROM core_products WHERE active = 1 ORDER BY name')
    .all() as Array<{ id: string; name: string; sku: string; unit: string }>;
  const selected = query.product ? products.find((product) => product.id === query.product) : undefined;
  const current = selected ? activeBom(db, selected.id) : null;
  const currentLines = current
    ? bomLines(db, current.id).map((line) => {
        const component = db.prepare('SELECT sku FROM core_products WHERE id = ?').get(line.component_product_id) as
          | { sku: string }
          | undefined;
        return {
          sku: component?.sku ?? line.component_product_id,
          qty: String(line.qty),
          scrapBp: String(line.scrap_bp),
          unit: line.unit,
        };
      })
    : [];
  const history = selected ? bomHistory(db, selected.id) : [];

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Bill of materials</h1>
          <p className="mt-1 text-sm text-slate-600">Satu BOM aktif per produk. Simpan baru menonaktifkan yang lama.</p>
        </div>
        <a href="/production" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
          Kembali
        </a>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}
      {query.saved ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">BOM tersimpan.</p>
      ) : null}

      <form method="get" className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="text-slate-700">Lihat produk</span>
          <select
            name="product"
            defaultValue={query.product ?? ''}
            className="mt-1 block w-64 rounded border border-slate-300 px-3 py-2"
          >
            <option value="">Pilih produk</option>
            {products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.sku} · {product.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
          Tampilkan
        </button>
      </form>

      <form action={submit} className="space-y-4 rounded border border-slate-200 bg-white p-4">
        <label className="block text-sm">
          <span className="text-slate-700">Produk</span>
          <select
            name="productId"
            required
            defaultValue={selected?.id ?? ''}
            className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
          >
            <option value="">Pilih produk</option>
            {products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.sku} · {product.name}
              </option>
            ))}
          </select>
        </label>
        <BomLinesEditor products={products} initialLines={currentLines} />
        <label className="block text-sm">
          <span className="text-slate-700">Catatan hasil</span>
          <input
            name="yieldNote"
            defaultValue={current?.yield_note ?? ''}
            className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
          />
        </label>
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Simpan BOM
        </button>
      </form>

      {selected ? (
        <section className="rounded border border-slate-200 bg-white">
          <header className="border-b border-slate-100 px-3 py-2">
            <h2 className="text-sm font-medium text-slate-900">Riwayat BOM {selected.sku}</h2>
          </header>
          {history.length === 0 ? (
            <p className="px-3 py-4 text-sm text-slate-500">Belum ada BOM.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {history.map((bom) => (
                <li key={bom.id} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
                  <span className="text-slate-700">
                    {bom.active === 1 ? 'Aktif' : 'Lama'} · {bom.yield_note ?? 'tanpa catatan'}
                  </span>
                  <span className="text-xs text-slate-500">{bom.created_at}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </section>
  );
}
