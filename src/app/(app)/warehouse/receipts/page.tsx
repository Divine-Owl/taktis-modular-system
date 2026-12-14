import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { parseCsv } from '@/core/csv/csv';
import { findProductBySku } from '@/core/catalog/catalog';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { EmptyState } from '@/components/ui/EmptyState';
import { listLocations } from '@/modules/warehouse/locations';
import { writeGuard } from '@/core/license/guard';
import { warehouseAccess } from '@/modules/warehouse/access';
import { createReceipt } from '@/modules/warehouse/receipts';
import { requireModulePage } from '@/core/modules/guard';
import { ReceiptReceivingForm } from './ReceiptReceivingForm';

export const dynamic = 'force-dynamic';

async function receive(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/login');
  const access = warehouseAccess(session.role);
  if (!access.ok) redirect(`/warehouse/receipts?error=${encodeURIComponent(access.message)}`);
  const writable = writeGuard();
  if (!writable.ok) redirect(`/warehouse/receipts?error=${encodeURIComponent(writable.message)}`);
  const raw = String(formData.get('lines') ?? '');
  const parsed = parseCsv(raw);
  const lines: Array<{ productId: string; qty: number; unitCost: number }> = [];
  for (const [offset, cells] of parsed.rows.entries()) {
    const sku = (cells[0] ?? '').trim();
    const product = findProductBySku(db, sku);
    if (!product) {
      redirect(`/warehouse/receipts?error=${encodeURIComponent(`baris ${offset + 1}: SKU tidak dikenal ${sku}`)}`);
    }
    lines.push({ productId: product.id, qty: Number(cells[1] ?? 0), unitCost: Number(cells[2] ?? 0) });
  }

  const result = createReceipt(db, {
    supplierPartyId: String(formData.get('supplierPartyId') ?? ''),
    locationId: String(formData.get('locationId') ?? ''),
    reference: String(formData.get('reference') ?? ''),
    receivedBy: session.id,
    note: String(formData.get('note') ?? '') || null,
    lines,
    idempotencyKey: `receipt:${String(formData.get('supplierPartyId') ?? '')}:${String(formData.get('reference') ?? '')}`,
  });
  revalidatePath('/warehouse/receipts');
  if (!result.ok) {
    redirect(`/warehouse/receipts?error=${encodeURIComponent(result.message ?? 'penerimaan gagal')}`);
  }
  redirect(`/warehouse/receipts?ok=${result.data.movements}`);
}

export default async function ReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  requireModulePage('warehouse');
  const params = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = warehouseAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Penerimaan Barang</h1>
        <EmptyState message="Akses ditolak" hint={access.message} />
      </section>
    );
  }
  const ready = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wh_stock_receipts'").get(),
  );
  if (!ready) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Penerimaan Barang</h1>
        <EmptyState message="Modul gudang belum terpasang" hint="Pasang modul Warehouse untuk mencatat penerimaan." />
      </section>
    );
  }

  const suppliers = db
    .prepare(
      "SELECT id, name FROM core_parties WHERE type IN ('supplier', 'both') AND merged_into_id IS NULL ORDER BY name",
    )
    .all() as Array<{ id: string; name: string }>;
  const locations = listLocations(db);
  const prefixes = db.prepare('SELECT prefix, party_id AS partyId FROM core_supplier_prefixes ORDER BY length(prefix) DESC').all() as Array<{ prefix: string; partyId: string }>;
  const products = db
    .prepare(
      'SELECT id, sku, name, barcode, pack_label AS packLabel, units_per_pack AS unitsPerPack, hpp_idr AS hppIdr FROM core_products WHERE active = 1 ORDER BY name',
    )
    .all() as Array<{
    id: string;
    sku: string;
    name: string;
    barcode: string | null;
    packLabel: string | null;
    unitsPerPack: number;
    hppIdr: number;
  }>;
  const receipts = db
    .prepare(
      `SELECT r.id, r.reference, r.received_at, r.received_by, p.name AS supplier,
              COUNT(l.id) AS line_count, COALESCE(SUM(l.qty), 0) AS total_qty
       FROM wh_stock_receipts r
       JOIN core_parties p ON p.id = r.supplier_party_id
       LEFT JOIN wh_stock_receipt_lines l ON l.receipt_id = r.id
       GROUP BY r.id
       ORDER BY r.received_at DESC, r.id
       LIMIT 25`,
    )
    .all() as Array<{
    id: string;
    reference: string;
    received_at: string;
    received_by: string;
    supplier: string;
    line_count: number;
    total_qty: number;
  }>;

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Penerimaan Barang</h1>
        <p className="mt-1 text-sm text-slate-600">Satu penerimaan, satu commit. Tidak ada status pesanan.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{params.error}</p>
      ) : null}
      {params.ok ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {params.ok} baris diterima.
        </p>
      ) : null}

      <ReceiptReceivingForm
        suppliers={suppliers}
        locations={locations.map((l) => ({ id: l.id, name: l.name }))}
        prefixes={prefixes}
        products={products}
      />

      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="px-3 py-2">Tanggal</th>
              <th className="px-3 py-2">Supplier</th>
              <th className="px-3 py-2">Referensi</th>
              <th className="px-3 py-2 text-right">Baris</th>
              <th className="px-3 py-2 text-right">Qty</th>
              <th className="px-3 py-2">Oleh</th>
            </tr>
          </thead>
          <tbody>
            {receipts.map((receipt) => (
              <tr key={receipt.id} className="border-b border-slate-100">
                <td className="px-3 py-2 text-slate-600">{receipt.received_at}</td>
                <td className="px-3 py-2">{receipt.supplier}</td>
                <td className="px-3 py-2 font-mono text-xs">{receipt.reference}</td>
                <td className="px-3 py-2 text-right tabular-nums">{receipt.line_count}</td>
                <td className="px-3 py-2 text-right tabular-nums">{receipt.total_qty}</td>
                <td className="px-3 py-2 text-slate-600">{receipt.received_by}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {receipts.length === 0 ? <p className="px-3 py-6 text-sm text-slate-500">Belum ada penerimaan.</p> : null}
      </div>
    </section>
  );
}
