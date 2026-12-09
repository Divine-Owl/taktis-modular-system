import { revalidatePath } from 'next/cache';
import { createProduct, listProducts } from '@/core/catalog/catalog';
import { getDatabase } from '@/core/db/runtime';
import { EmptyState } from '@/components/ui/EmptyState';

export const dynamic = 'force-dynamic';

async function create(formData: FormData): Promise<void> {
  'use server';
  createProduct(getDatabase(), {
    sku: String(formData.get('sku') ?? ''),
    name: String(formData.get('name') ?? ''),
    priceIdr: Number(formData.get('priceIdr') ?? 0),
    hppIdr: Number(formData.get('hppIdr') ?? 0),
    barcode: String(formData.get('barcode') ?? '') || null,
  });
  revalidatePath('/catalog');
}

function idr(value: number): string {
  return `Rp${value.toLocaleString('id-ID')}`;
}

export default function CatalogPage() {
  const products = listProducts(getDatabase());
  return (
    <section className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Katalog Produk</h1>

      <form action={create} className="grid gap-3 rounded border border-slate-200 bg-white p-4 sm:grid-cols-5">
        <input name="sku" placeholder="SKU" required className="rounded border border-slate-300 px-3 py-2" />
        <input name="name" placeholder="Nama produk" required className="rounded border border-slate-300 px-3 py-2" />
        <input name="hppIdr" type="number" min={0} placeholder="HPP" className="rounded border border-slate-300 px-3 py-2" />
        <input name="priceIdr" type="number" min={0} placeholder="Harga jual" className="rounded border border-slate-300 px-3 py-2" />
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-white">Tambah</button>
      </form>

      {products.length === 0 ? (
        <EmptyState message="Belum ada produk" hint="Tambahkan produk pertama lewat formulir di atas." />
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-2">SKU</th>
              <th className="py-2">Nama</th>
              <th className="py-2 text-right">HPP</th>
              <th className="py-2 text-right">Harga</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr key={product.id} className="border-b border-slate-100">
                <td className="py-2 font-mono text-xs">{product.sku}</td>
                <td className="py-2">{product.name}</td>
                <td className="py-2 text-right">{idr(product.hpp_idr)}</td>
                <td className="py-2 text-right">{idr(product.price_idr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
