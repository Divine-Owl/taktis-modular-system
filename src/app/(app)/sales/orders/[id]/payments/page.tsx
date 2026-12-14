import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import type { Role } from '@/core/auth/permissions';
import { getDatabase } from '@/core/db/runtime';
import { createFilePort } from '@/core/files/files';
import { listPayments, paymentSummary, recordPayment } from '@/modules/sales/payments';
import { getOrder } from '@/modules/sales/orders';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function allowed(role: Role | null): boolean {
  return role === 'owner' || role === 'staff';
}

async function submit(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!allowed(session?.role ?? null)) redirect('/login');

  const orderId = String(formData.get('orderId') ?? '');
  const file = formData.get('proof');
  const paidAtRaw = String(formData.get('paidAt') ?? '').trim();
  const amount = Number(String(formData.get('amountIdr') ?? '').trim());

  let proof: { filename: string; mimeType: string; bytes: Uint8Array } | undefined;
  if (file instanceof File && file.size > 0) {
    proof = {
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      bytes: new Uint8Array(await file.arrayBuffer()),
    };
  }

  const result = recordPayment(
    db,
    { files: createFilePort(db) },
    {
      orderId,
      method: String(formData.get('method') ?? 'transfer') as 'transfer' | 'cash' | 'gateway',
      amountIdr: amount,
      recordedBy: session?.id ?? 'session',
      ...(paidAtRaw === '' ? {} : { paidAt: new Date(`${paidAtRaw}T00:00:00.000Z`) }),
      ...(proof ? { proof } : {}),
    },
  );
  revalidatePath(`/sales/orders/${orderId}/payments`);
  if (!result.ok) {
    redirect(`/sales/orders/${orderId}/payments?error=${encodeURIComponent(result.message ?? 'pembayaran gagal')}`);
  }
  redirect(`/sales/orders/${orderId}/payments?recorded=${result.data.summary.state}`);
}

const STATE_LABEL = {
  unpaid: 'Belum dibayar',
  partial: 'Dibayar sebagian',
  paid: 'Lunas',
  overpaid: 'Kelebihan bayar',
} as const;

export default async function PaymentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; recorded?: string }>;
}) {
  requireModulePage('sales');
  const { id } = await params;
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!allowed(session?.role ?? null)) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Pembayaran</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak.</p>
      </section>
    );
  }

  const order = getOrder(db, id);
  if (!order) notFound();
  const summary = paymentSummary(db, id);
  const rows = listPayments(db, id);

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Pembayaran {order.number}</h1>
        <p className="mt-1 text-sm text-slate-600">
          Total Rp{order.total_idr.toLocaleString('id-ID')} · status {STATE_LABEL[summary?.state ?? 'unpaid']}
        </p>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{query.error}</p>
      ) : null}
      {query.recorded ? (
        <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Pembayaran tersimpan. Status {STATE_LABEL[query.recorded as keyof typeof STATE_LABEL] ?? query.recorded}.
        </p>
      ) : null}

      <dl className="grid gap-3 sm:grid-cols-3">
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Dibayar</dt>
          <dd className="text-sm font-medium text-slate-900">Rp{(summary?.paidIdr ?? 0).toLocaleString('id-ID')}</dd>
        </div>
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Sisa</dt>
          <dd className="text-sm font-medium text-slate-900">Rp{(summary?.balanceIdr ?? order.total_idr).toLocaleString('id-ID')}</dd>
        </div>
        <div className="rounded border border-slate-200 bg-white p-3">
          <dt className="text-xs uppercase text-slate-500">Status</dt>
          <dd className="text-sm font-medium text-slate-900">{STATE_LABEL[summary?.state ?? 'unpaid']}</dd>
        </div>
      </dl>

      <table className="w-full border-collapse overflow-hidden rounded border border-slate-200 bg-white text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
          <tr>
            <th className="px-3 py-2">Tanggal</th>
            <th className="px-3 py-2">Metode</th>
            <th className="px-3 py-2 text-right">Jumlah</th>
            <th className="px-3 py-2">Bukti</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="px-3 py-4 text-slate-500" colSpan={4}>
                Belum ada pembayaran.
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id} className="border-t border-slate-100">
                <td className="px-3 py-2">{row.paid_at.slice(0, 10)}</td>
                <td className="px-3 py-2">{row.method}</td>
                <td className="px-3 py-2 text-right">Rp{row.amount_idr.toLocaleString('id-ID')}</td>
                <td className="px-3 py-2">{row.proof_file_id ? 'terlampir' : '-'}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      <form action={submit} className="grid gap-3 rounded border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <input type="hidden" name="orderId" value={order.id} />
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Jumlah</span>
          <input
            name="amountIdr"
            type="number"
            min={1}
            required
            defaultValue={summary && summary.balanceIdr > 0 ? summary.balanceIdr : undefined}
            className="w-full rounded border border-slate-300 px-3 py-2"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Metode</span>
          <select name="method" className="w-full rounded border border-slate-300 px-3 py-2">
            <option value="transfer">Transfer</option>
            <option value="cash">Tunai</option>
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Tanggal bayar</span>
          <input name="paidAt" type="date" className="w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600">Bukti (PNG, JPEG, PDF)</span>
          <input
            name="proof"
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            className="w-full rounded border border-slate-300 px-3 py-2"
          />
        </label>
        <div className="sm:col-span-2">
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Simpan pembayaran
          </button>
        </div>
      </form>
    </section>
  );
}
