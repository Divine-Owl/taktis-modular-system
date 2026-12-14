import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { EmptyState } from '@/components/ui/EmptyState';
import { writeGuard } from '@/core/license/guard';
import { warehouseAccess } from '@/modules/warehouse/access';
import { importOpeningStock, listOpeningImports } from '@/modules/warehouse/import';
import { BarcodeScan } from './BarcodeScan';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function importStock(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/login');
  const access = warehouseAccess(session.role);
  if (!access.ok) redirect(`/warehouse?error=${encodeURIComponent(access.message)}`);
  const writable = writeGuard();
  if (!writable.ok) redirect(`/warehouse?error=${encodeURIComponent(writable.message)}`);
  const csv = String(formData.get('csv') ?? '');
  const result = importOpeningStock(db, { csv, importedBy: session.id });
  revalidatePath('/warehouse');
  if (!result.ok) {
    redirect(`/warehouse?error=${encodeURIComponent(result.message ?? 'impor gagal')}`);
  }
  redirect(`/warehouse?imported=${result.data.imported}&skipped=${result.data.skipped.length}`);
}

interface StockRow {
  location_id: string;
  location_name: string;
  product_id: string;
  sku: string;
  name: string;
  barcode: string | null;
  on_hand: number;
  reserved: number;
  min_stock: number;
}

function installed(sqlite: ReturnType<typeof getDatabase>): boolean {
  return Boolean(
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wh_stock_levels'").get(),
  );
}

export default async function WarehousePage({
  searchParams,
}: {
  searchParams: Promise<{ imported?: string; skipped?: string; error?: string }>;
}) {
  requireModulePage('warehouse');
  const params = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = warehouseAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Gudang</h1>
        <EmptyState message="Akses ditolak" hint={access.message} />
      </section>
    );
  }
  if (!installed(db)) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Gudang</h1>
        <EmptyState message="Modul gudang belum terpasang" hint="Pasang modul Warehouse untuk mencatat stok." />
      </section>
    );
  }

  const rows = db
    .prepare(
      `SELECT l.location_id, loc.name AS location_name, l.product_id, p.sku, p.name, p.barcode,
              l.on_hand, l.reserved, l.min_stock
       FROM wh_stock_levels l
       JOIN wh_locations loc ON loc.id = l.location_id
       JOIN core_products p ON p.id = l.product_id
       WHERE p.active = 1
       ORDER BY loc.name, p.name`,
    )
    .all() as StockRow[];
  const imports = listOpeningImports(db, 5);
  const barcodes: Record<string, string> = {};
  for (const row of rows) {
    if (row.barcode) barcodes[row.barcode] = `product-${row.product_id}`;
  }

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Gudang</h1>
        <p className="mt-1 text-sm text-slate-600">Stok per lokasi. Angka asli ada di ledger pergerakan.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{params.error}</p>
      ) : null}
      {params.imported ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {params.imported} baris diimpor, {params.skipped ?? '0'} dilewati.
        </p>
      ) : null}

      <BarcodeScan barcodes={barcodes} />

      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="px-3 py-2">Lokasi</th>
              <th className="px-3 py-2">SKU</th>
              <th className="px-3 py-2">Nama</th>
              <th className="px-3 py-2 text-right">On hand</th>
              <th className="px-3 py-2 text-right">Reserved</th>
              <th className="px-3 py-2 text-right">Tersedia</th>
              <th className="px-3 py-2 text-right">Ambang</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const available = row.on_hand - row.reserved;
              const low = available < row.min_stock;
              return (
                <tr
                  key={`${row.location_id}:${row.product_id}`}
                  id={`product-${row.product_id}`}
                  tabIndex={-1}
                  className={`border-b border-slate-100 outline-none focus:bg-amber-50 ${low ? 'bg-red-50/40' : ''}`}
                >
                  <td className="px-3 py-2 text-slate-600">{row.location_name}</td>
                  <td className="px-3 py-2 font-mono text-xs">{row.sku}</td>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.on_hand}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.reserved}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${low ? 'font-semibold text-red-700' : ''}`}>
                    {available}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.min_stock}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="px-3 py-6 text-sm text-slate-500">Belum ada produk aktif.</p> : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <form action={importStock} className="space-y-3 rounded border border-slate-200 bg-white p-4">
          <div>
            <h2 className="font-medium text-slate-900">Impor stok awal</h2>
            <p className="text-sm text-slate-600">Kolom: sku, quantity, location (opsional), note (opsional).</p>
          </div>
          <textarea
            name="csv"
            required
            rows={6}
            placeholder={'sku,quantity\nK-1,12\nK-2,7,Gudang Utama,stok awal'}
            className="w-full rounded border border-slate-300 px-3 py-2 font-mono text-sm"
          />
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Impor
          </button>
        </form>

        <div className="rounded border border-slate-200 bg-white p-4">
          <h2 className="font-medium text-slate-900">Impor terakhir</h2>
          {imports.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Belum ada impor stok awal.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm text-slate-600">
              {imports.map((row) => (
                <li key={row.id}>
                  {row.created_at} · {row.imported_rows} baris, {row.skipped_rows} dilewati · {row.imported_by}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
