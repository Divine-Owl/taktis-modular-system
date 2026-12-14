import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { productionAccess } from '@/modules/production/access';
import { activeBatchCount, overdueBatchCount, stageBoard } from '@/modules/production/yield';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

const STAGE_LABEL = {
  queued: 'Antrean',
  in_progress: 'Dikerjakan',
  qc: 'Quality check',
  completed: 'Selesai',
  cancelled: 'Dibatalkan',
} as const;

const BOARD_STAGES = ['queued', 'in_progress', 'qc'] as const;

export default async function ProductionPage() {
  requireModulePage('production');
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = productionAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Produksi</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const now = new Date();
  const board = stageBoard(db, now);
  const active = activeBatchCount(db);
  const overdue = overdueBatchCount(db, now);

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Produksi</h1>
          <p className="mt-1 text-sm text-slate-600">
            {active} batch aktif{overdue > 0 ? `, ${overdue} terlambat` : ''}.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/production/boms" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Bill of materials
          </Link>
          <Link href="/production/batches/new" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Batch baru
          </Link>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        {BOARD_STAGES.map((stage) => {
          const column = board.find((entry) => entry.stage === stage);
          return (
            <section key={stage} className="rounded border border-slate-200 bg-white">
              <header className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <h2 className="text-sm font-medium text-slate-900">{STAGE_LABEL[stage]}</h2>
                <span className="text-xs text-slate-500">{column?.batches.length ?? 0}</span>
              </header>
              <ul className="divide-y divide-slate-100">
                {(column?.batches.length ?? 0) === 0 ? (
                  <li className="px-3 py-4 text-sm text-slate-500">Tidak ada batch.</li>
                ) : (
                  column?.batches.map((batch) => (
                    <li key={batch.id} className="px-3 py-3">
                      <Link href={`/production/batches/${batch.id}`} className="text-sm font-medium text-slate-900 underline">
                        {batch.code}
                      </Link>
                      <p className="mt-1 text-sm text-slate-700">{batch.productName}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Target {batch.targetQty}
                        {batch.actualQty === null ? '' : ` · hasil ${batch.actualQty}`}
                        {batch.dueDate ? ` · jatuh tempo ${batch.dueDate}` : ''}
                        {batch.assigneeName ? ` · ${batch.assigneeName}` : ''}
                      </p>
                      {batch.overdue ? (
                        <p className="mt-1 inline-block rounded bg-red-50 px-2 py-0.5 text-xs text-red-700">Terlambat</p>
                      ) : null}
                    </li>
                  ))
                )}
              </ul>
            </section>
          );
        })}
      </div>

      {board
        .filter((column) => column.stage === 'completed' || column.stage === 'cancelled')
        .map((column) => (
          <section key={column.stage} className="rounded border border-slate-200 bg-white">
            <header className="border-b border-slate-100 px-3 py-2">
              <h2 className="text-sm font-medium text-slate-900">{STAGE_LABEL[column.stage]}</h2>
            </header>
            {column.batches.length === 0 ? (
              <p className="px-3 py-4 text-sm text-slate-500">Belum ada batch.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {column.batches.slice(0, 20).map((batch) => (
                  <li key={batch.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <Link href={`/production/batches/${batch.id}`} className="font-medium text-slate-900 underline">
                      {batch.code}
                    </Link>
                    <span className="text-slate-600">{batch.productName}</span>
                    <span className="text-slate-500">
                      Target {batch.targetQty}
                      {batch.actualQty === null ? '' : ` · hasil ${batch.actualQty}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
    </section>
  );
}
