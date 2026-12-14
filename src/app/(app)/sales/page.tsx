import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { salesAccess } from '@/modules/sales/access';
import { bookedOrders, salesTotals } from '@/modules/sales/reports';
import { paymentSummary } from '@/modules/sales/payments';
import type { OrderRow } from '@/modules/sales/schema';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

const STATE_LABEL = {
  draft: 'Draft',
  confirmed: 'Dikonfirmasi',
  paid: 'Lunas',
  fulfilled: 'Selesai',
  cancelled: 'Dibatalkan',
} as const;

function startOfMonth(now: Date): string {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return first.toISOString();
}

export default async function SalesPage() {
  requireModulePage('sales');
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = salesAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Penjualan</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const month = salesTotals(db, { from: startOfMonth(new Date()) });
  const orders = db
    .prepare('SELECT * FROM sales_orders ORDER BY created_at DESC, id DESC LIMIT 50')
    .all() as OrderRow[];
  const booked = bookedOrders(db, { from: startOfMonth(new Date()) });
  const channelNames = new Map(
    (db.prepare('SELECT id, name FROM sales_channels').all() as Array<{ id: string; name: string }>).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const customers = new Map(
    (db.prepare('SELECT id, name FROM core_parties').all() as Array<{ id: string; name: string }>).map((row) => [
      row.id,
      row.name,
    ]),
  );

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Penjualan</h1>
          <p className="mt-1 text-sm text-slate-600">Pesanan, pembayaran, dan margin.</p>
        </div>
        <Link href="/sales/orders/new" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Pesanan baru
        </Link>
      </header>

      <dl className="grid gap-3 sm:grid-cols-4">
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Omzet bulan ini</dt>
          <dd className="text-sm font-medium text-slate-900">Rp{month.revenueIdr.toLocaleString('id-ID')}</dd>
        </div>
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">HPP</dt>
          <dd className="text-sm font-medium text-slate-900">Rp{month.hppIdr.toLocaleString('id-ID')}</dd>
        </div>
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Margin</dt>
          <dd className="text-sm font-medium text-slate-900">Rp{month.marginIdr.toLocaleString('id-ID')}</dd>
        </div>
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Pesanan lunas</dt>
          <dd className="text-sm font-medium text-slate-900">{booked.length}</dd>
        </div>
      </dl>

      <table className="w-full border-collapse overflow-hidden rounded border border-slate-200 bg-white text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
          <tr>
            <th className="px-3 py-2">Nomor</th>
            <th className="px-3 py-2">Pelanggan</th>
            <th className="px-3 py-2">Kanal</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2 text-right">Total</th>
            <th className="px-3 py-2 text-right">Dibayar</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {orders.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                Belum ada pesanan. Mulai dengan Pesanan baru.
              </td>
            </tr>
          ) : (
            orders.map((order) => {
              const summary = paymentSummary(db, order.id);
              return (
                <tr key={order.id} className="border-t border-slate-100">
                  <td className="px-3 py-2 font-medium text-slate-900">{order.number}</td>
                  <td className="px-3 py-2">{customers.get(order.party_id) ?? '-'}</td>
                  <td className="px-3 py-2">{order.channel_id ? (channelNames.get(order.channel_id) ?? '-') : '-'}</td>
                  <td className="px-3 py-2">{STATE_LABEL[order.status]}</td>
                  <td className="px-3 py-2 text-right">Rp{order.total_idr.toLocaleString('id-ID')}</td>
                  <td className="px-3 py-2 text-right">
                    Rp{(summary?.paidIdr ?? 0).toLocaleString('id-ID')}
                    {summary?.state === 'overpaid' ? ' (lebih)' : ''}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Link href={`/sales/orders/${order.id}/payments`} className="text-slate-600 underline">
                      Bayar
                    </Link>
                    <Link href={`/sales/orders/${order.id}/invoice`} className="ml-3 text-slate-600 underline">
                      Invoice
                    </Link>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </section>
  );
}
