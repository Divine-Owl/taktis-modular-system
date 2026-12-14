import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { parseCsv } from '@/core/csv/csv';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import type { Role } from '@/core/auth/permissions';
import { createCatalogPort, createPartyPort } from '@/core/parties/ports';
import { getDatabase } from '@/core/db/runtime';
import { createOrder } from '@/modules/sales/orders';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const role: Role = (token ? findSession(db, token)?.role : null) ?? 'staff';
  const catalog = createCatalogPort(db);
  const partyPhone = String(formData.get('partyPhone') ?? '').trim();

  const parsed = parseCsv(String(formData.get('lines') ?? ''));
  const lines: Array<{ productId: string; qty: number; unitPriceIdr?: number; discountIdr?: number }> = [];
  for (const [offset, cells] of parsed.rows.entries()) {
    const sku = (cells[0] ?? '').trim();
    const product = await catalog.getBySku(sku);
    if (!product.ok) {
      redirect(`/sales/orders/new?error=${encodeURIComponent(`baris ${offset + 1}: SKU tidak dikenal ${sku}`)}`);
    }
    const price = (cells[2] ?? '').trim();
    const discount = (cells[3] ?? '').trim();
    lines.push({
      productId: product.data.productId,
      qty: Number(cells[1] ?? 0),
      ...(price === '' ? {} : { unitPriceIdr: Number(price) }),
      ...(discount === '' ? {} : { discountIdr: Number(discount) }),
    });
  }

  const result = await createOrder(
    db,
    { catalog, party: createPartyPort(db) },
    {
      party: { phone: partyPhone },
      channelId: String(formData.get('channelId') ?? '') || null,
      lines,
      actorUserId: 'session',
      actorRole: role,
      note: String(formData.get('note') ?? '') || null,
    },
  );
  revalidatePath('/sales/orders/new');
  if (!result.ok) {
    redirect(`/sales/orders/new?error=${encodeURIComponent(result.message ?? 'pesanan gagal')}`);
  }
  redirect(`/sales/orders/new?created=${encodeURIComponent(result.data.number)}`);
}

export default async function NewOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; created?: string }>;
}) {
  requireModulePage('sales');
  const params = await searchParams;
  const db = getDatabase();
  const parties = db
    .prepare(
      "SELECT name, phone FROM core_parties WHERE type IN ('customer', 'both') AND merged_into_id IS NULL AND phone IS NOT NULL ORDER BY name",
    )
    .all() as Array<{ name: string; phone: string }>;
  const channels = db.prepare('SELECT id, name, fee_percent_bp FROM sales_channels WHERE active = 1 ORDER BY name').all() as Array<{
    id: string;
    name: string;
    fee_percent_bp: number;
  }>;

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Pesanan Baru</h1>
        <p className="mt-1 text-sm text-slate-600">Harga dan HPP disalin saat simpan. Diskon per baris.</p>
      </header>

      {params.error ? (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{params.error}</p>
      ) : null}
      {params.created ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Pesanan {params.created} tersimpan sebagai draft.
        </p>
      ) : null}

      <form action={submit} className="grid gap-3 rounded border border-slate-200 bg-white p-4 lg:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Pelanggan</span>
          <select name="partyPhone" required className="w-full rounded border border-slate-300 px-3 py-2">
            <option value="">Pilih pelanggan</option>
            {parties.map((party) => (
              <option key={party.phone} value={party.phone}>
                {party.name} · {party.phone}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Kanal</span>
          <select name="channelId" className="w-full rounded border border-slate-300 px-3 py-2">
            <option value="">Tanpa kanal</option>
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.name} ({channel.fee_percent_bp / 100}%)
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm lg:col-span-2">
          <span className="text-slate-600">Baris: SKU, qty, harga (opsional), diskon (opsional)</span>
          <textarea
            name="lines"
            required
            rows={6}
            placeholder={'K-1,2,,5000\nK-2,1'}
            className="w-full rounded border border-slate-300 px-3 py-2 font-mono text-sm"
          />
        </label>
        <label className="space-y-1 text-sm lg:col-span-2">
          <span className="text-slate-600">Catatan</span>
          <input name="note" className="w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <div className="lg:col-span-2">
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Simpan draft
          </button>
        </div>
      </form>
    </section>
  );
}
