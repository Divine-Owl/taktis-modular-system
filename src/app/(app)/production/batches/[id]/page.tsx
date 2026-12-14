import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { productionAccess } from '@/modules/production/access';
import { batchMaterials, getBatch } from '@/modules/production/batches';
import { completeBatch } from '@/modules/production/complete';
import { startBatch } from '@/modules/production/start';
import { advanceStage, stageLogs } from '@/modules/production/stages';
import type { Stage } from '@/modules/production/schema';
import { batchYield } from '@/modules/production/yield';
import { createLocationPort } from '@/modules/warehouse/ports/location';
import { createStockPort } from '@/modules/warehouse/ports/stock';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

const STAGE_LABEL = {
  queued: 'Antrean',
  in_progress: 'Dikerjakan',
  qc: 'Quality check',
  completed: 'Selesai',
  cancelled: 'Dibatalkan',
} as const;

async function actor(): Promise<{ id: string }> {
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  return { id: session?.id ?? 'session' };
}

async function start(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const user = await actor();
  const batchId = String(formData.get('batchId') ?? '');
  const result = await startBatch(
    db,
    { stock: createStockPort(db), location: createLocationPort(db) },
    { batchId, actorUserId: user.id },
    new Date(),
  );
  revalidatePath(`/production/batches/${batchId}`);
  revalidatePath('/production');
  if (!result.ok) {
    redirect(`/production/batches/${batchId}?error=${encodeURIComponent(result.message ?? 'batch gagal dimulai')}`);
  }
  redirect(`/production/batches/${batchId}`);
}

async function advance(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const user = await actor();
  const batchId = String(formData.get('batchId') ?? '');
  const to = String(formData.get('to') ?? '') as Stage;
  const result = advanceStage(
    db,
    {
      batchId,
      to,
      actorUserId: user.id,
      reason: String(formData.get('reason') ?? '') || null,
    },
    new Date(),
  );
  revalidatePath(`/production/batches/${batchId}`);
  revalidatePath('/production');
  if (!result.ok) {
    redirect(`/production/batches/${batchId}?error=${encodeURIComponent(result.message ?? 'tahap gagal diubah')}`);
  }
  redirect(`/production/batches/${batchId}`);
}

async function complete(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const user = await actor();
  const batchId = String(formData.get('batchId') ?? '');
  const result = completeBatch(
    db,
    { stock: createStockPort(db) },
    {
      batchId,
      actualQty: Number(formData.get('actualQty') ?? 0),
      actorUserId: user.id,
      note: String(formData.get('note') ?? '') || null,
    },
    new Date(),
  );
  revalidatePath(`/production/batches/${batchId}`);
  revalidatePath('/production');
  if (!result.ok) {
    redirect(`/production/batches/${batchId}?error=${encodeURIComponent(result.message ?? 'batch gagal diselesaikan')}`);
  }
  redirect(`/production/batches/${batchId}`);
}

export default async function BatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('production');
  const { id } = await params;
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = productionAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Batch</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const batch = getBatch(db, id);
  if (!batch) notFound();
  const product = db.prepare('SELECT name, sku FROM core_products WHERE id = ?').get(batch.product_id) as
    | { name: string; sku: string }
    | undefined;
  const assignee = batch.assignee_user_id
    ? (db.prepare('SELECT name FROM core_users WHERE id = ?').get(batch.assignee_user_id) as { name: string } | undefined)
    : undefined;
  const yieldView = batchYield(db, batch.id);
  const materials = batchMaterials(db, batch.id);
  const logs = stageLogs(db, batch.id);
  const active = batch.stage !== 'completed' && batch.stage !== 'cancelled';

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">
            <Link href="/production" className="underline">
              Produksi
            </Link>{' '}
            / {batch.code}
          </p>
          <h1 className="text-xl font-semibold text-slate-900">{product?.name ?? batch.product_id}</h1>
          <p className="mt-1 text-sm text-slate-600">
            {STAGE_LABEL[batch.stage]} · target {batch.target_qty}
            {batch.due_date ? ` · jatuh tempo ${batch.due_date}` : ''}
            {assignee ? ` · ${assignee.name}` : ''}
          </p>
        </div>
        <p className="text-sm text-slate-600">
          Hasil: {yieldView?.actualQty ?? '-'}
          {yieldView?.variance !== null && yieldView?.variance !== undefined
            ? ` (${yieldView.variance >= 0 ? '+' : ''}${yieldView.variance})`
            : ''}
          {batch.cost_idr !== null && batch.cost_idr !== undefined
            ? ` · biaya bahan Rp${batch.cost_idr.toLocaleString('id-ID')}`
            : ''}
        </p>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}

      {batch.stage === 'queued' ? (
        <div className="flex flex-wrap gap-2">
          <form action={start}>
            <input type="hidden" name="batchId" value={batch.id} />
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Mulai dan reservasi material
            </button>
          </form>
          <form action={advance} className="flex items-end gap-2">
            <input type="hidden" name="batchId" value={batch.id} />
            <input type="hidden" name="to" value="cancelled" />
            <input
              name="reason"
              required
              placeholder="Alasan batal"
              className="rounded border border-slate-300 px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded border border-red-300 px-3 py-2 text-sm text-red-700">
              Batalkan
            </button>
          </form>
        </div>
      ) : null}

      {batch.stage === 'in_progress' || batch.stage === 'qc' ? (
        <div className="flex flex-wrap gap-2">
          {batch.stage === 'in_progress' ? (
            <form action={advance}>
              <input type="hidden" name="batchId" value={batch.id} />
              <input type="hidden" name="to" value="qc" />
              <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
                Kirim ke QC
              </button>
            </form>
          ) : (
            <form action={complete} className="flex items-end gap-2">
              <input type="hidden" name="batchId" value={batch.id} />
              <label className="text-sm">
                <span className="text-slate-700">Hasil aktual</span>
                <input
                  name="actualQty"
                  type="number"
                  min="0.001"
                  step="any"
                  required
                  className="mt-1 block rounded border border-slate-300 px-3 py-2"
                />
              </label>
              <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
                Selesaikan
              </button>
            </form>
          )}
          <form action={advance} className="flex items-end gap-2">
            <input type="hidden" name="batchId" value={batch.id} />
            <input type="hidden" name="to" value="cancelled" />
            <input
              name="reason"
              required
              placeholder="Alasan batal"
              className="rounded border border-slate-300 px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded border border-red-300 px-3 py-2 text-sm text-red-700">
              Batalkan
            </button>
          </form>
        </div>
      ) : null}

      {!active ? (
        <p className="rounded border border-slate-200 bg-white p-3 text-sm text-slate-600">
          Batch {STAGE_LABEL[batch.stage].toLowerCase()}. Tidak ada aksi tahap.
        </p>
      ) : null}

      <section className="rounded border border-slate-200 bg-white">
        <header className="border-b border-slate-100 px-3 py-2">
          <h2 className="text-sm font-medium text-slate-900">Material</h2>
        </header>
        <table className="w-full border-collapse text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Komponen</th>
              <th className="px-3 py-2 text-right">Rencana</th>
              <th className="px-3 py-2 text-right">Reservasi</th>
              <th className="px-3 py-2 text-right">Terpakai</th>
            </tr>
          </thead>
          <tbody>
            {materials.map((material) => {
              const component = db.prepare('SELECT name, sku FROM core_products WHERE id = ?').get(material.component_product_id) as
                | { name: string; sku: string }
                | undefined;
              return (
                <tr key={material.id} className="border-t border-slate-100">
                  <td className="px-3 py-2">
                    {component?.sku} · {component?.name ?? material.component_product_id}
                  </td>
                  <td className="px-3 py-2 text-right">{material.planned_qty}</td>
                  <td className="px-3 py-2 text-right">{material.reserved_qty}</td>
                  <td className="px-3 py-2 text-right">{material.consumed_qty}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="rounded border border-slate-200 bg-white">
        <header className="border-b border-slate-100 px-3 py-2">
          <h2 className="text-sm font-medium text-slate-900">Riwayat tahap</h2>
        </header>
        {logs.length === 0 ? (
          <p className="px-3 py-4 text-sm text-slate-500">Belum ada perpindahan tahap.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {logs.map((log) => (
              <li key={log.id} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
                <span className="text-slate-700">
                  {log.from_stage ? `${STAGE_LABEL[log.from_stage]} → ` : ''}
                  {STAGE_LABEL[log.to_stage]}
                  {log.note ? ` · ${log.note}` : ''}
                </span>
                <span className="text-xs text-slate-500">
                  {log.actor_user_id} · {log.created_at}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
