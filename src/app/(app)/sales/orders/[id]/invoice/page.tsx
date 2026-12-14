import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDatabase } from '@/core/db/runtime';
import { invoiceView } from '@/modules/sales/invoice';
import { PrintButton } from './PrintButton';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  requireModulePage('sales');
  const { id } = await params;
  const db = getDatabase();
  const view = invoiceView(db, id);
  if (!view.ok) notFound();

  const { invoice, order, items, business, netIdr } = view.data;
  const customer = db.prepare('SELECT name, phone FROM core_parties WHERE id = ?').get(order.party_id) as
    | { name: string; phone: string | null }
    | undefined;

  return (
    <section className="space-y-4">
      <div data-print="hide" className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Invoice {invoice.number}</h1>
        <div className="flex items-center gap-2">
          <Link href={`/sales/orders/${order.id}/payments`} className="text-sm text-slate-600 underline">
            Pembayaran
          </Link>
          <PrintButton />
        </div>
      </div>

      <article className="print-sheet space-y-4 rounded border border-slate-200 bg-white p-6">
        <header className="flex items-start justify-between border-b border-slate-200 pb-3">
          <div>
            <p className="text-lg font-semibold text-slate-900">{business.name}</p>
            {business.address ? <p className="text-sm text-slate-600">{business.address}</p> : null}
            {business.phone ? <p className="text-sm text-slate-600">{business.phone}</p> : null}
          </div>
          <div className="text-right text-sm text-slate-600">
            <p className="font-medium text-slate-900">Invoice {invoice.number}</p>
            <p>Tanggal {invoice.issued_at.slice(0, 10)}</p>
            <p>Pesanan {order.number}</p>
          </div>
        </header>

        <div className="text-sm text-slate-700">
          <p className="text-xs uppercase text-slate-500">Ditagihkan kepada</p>
          <p className="font-medium text-slate-900">{customer?.name ?? '-'}</p>
          {customer?.phone ? <p>{customer.phone}</p> : null}
        </div>

        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500">
              <th className="py-1">SKU</th>
              <th className="py-1">Item</th>
              <th className="py-1 text-right">Qty</th>
              <th className="py-1 text-right">Harga</th>
              <th className="py-1 text-right">Jumlah</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-slate-100">
                <td className="py-1">{item.sku_snapshot}</td>
                <td className="py-1">{item.name_snapshot}</td>
                <td className="py-1 text-right">{item.qty}</td>
                <td className="py-1 text-right">Rp{item.unit_price_idr.toLocaleString('id-ID')}</td>
                <td className="py-1 text-right">Rp{item.line_total_idr.toLocaleString('id-ID')}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="ml-auto w-full max-w-xs space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-slate-600">Subtotal</dt>
            <dd>Rp{order.subtotal_idr.toLocaleString('id-ID')}</dd>
          </div>
          {order.discount_idr > 0 ? (
            <div className="flex justify-between">
              <dt className="text-slate-600">Diskon</dt>
              <dd>-Rp{order.discount_idr.toLocaleString('id-ID')}</dd>
            </div>
          ) : null}
          {order.fee_idr > 0 ? (
            <div className="flex justify-between">
              <dt className="text-slate-600">Biaya kanal</dt>
              <dd>Rp{order.fee_idr.toLocaleString('id-ID')}</dd>
            </div>
          ) : null}
          <div className="flex justify-between">
            <dt className="text-slate-600">Termasuk PPN {(invoice.tax_rate_bp / 100).toFixed(2)}%</dt>
            <dd>Rp{invoice.tax_idr.toLocaleString('id-ID')}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-600">Dasar pengenaan</dt>
            <dd>Rp{netIdr.toLocaleString('id-ID')}</dd>
          </div>
          <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold text-slate-900">
            <dt>Total</dt>
            <dd>Rp{invoice.total_idr.toLocaleString('id-ID')}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-600">Status pesanan</dt>
            <dd>{order.status}</dd>
          </div>
        </dl>

        {business.receiptHeader ? (
          <p className="border-t border-slate-200 pt-3 text-xs text-slate-600">{business.receiptHeader}</p>
        ) : null}
      </article>
    </section>
  );
}
