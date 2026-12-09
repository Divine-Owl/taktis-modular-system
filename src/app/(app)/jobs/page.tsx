import { getDatabase } from '@/core/db/runtime';
import { listJobRuns, listJobs } from '@/core/jobs/jobs';
import { EmptyState } from '@/components/ui/EmptyState';

export const dynamic = 'force-dynamic';

export default function JobsPage() {
  const db = getDatabase();
  const jobs = listJobs(db);

  return (
    <section className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Jadwal dan Riwayat</h1>
      {jobs.length === 0 ? (
        <EmptyState message="Belum ada jadwal" hint="Modul yang terpasang mendaftarkan jadwalnya sendiri." />
      ) : (
        <div className="space-y-4">
          {jobs.map((job) => {
            const runs = listJobRuns(db, job.id, 5);
            return (
              <article key={job.id} className="rounded border border-slate-200 bg-white p-4">
                <header className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-medium text-slate-900">{job.name}</h2>
                  <span className="text-xs text-slate-500">
                    {job.schedule ?? 'sekali'} · {job.status} · percobaan {job.attempts}
                  </span>
                </header>
                <p className="mt-1 text-xs text-slate-500">Jalan berikutnya: {job.run_at}</p>
                {runs.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-500">Belum pernah berjalan.</p>
                ) : (
                  <table className="mt-3 w-full border-collapse text-xs">
                    <thead>
                      <tr className="text-left text-slate-500">
                        <th className="py-1">Mulai</th>
                        <th className="py-1">Selesai</th>
                        <th className="py-1">Hasil</th>
                        <th className="py-1">Galat</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((run) => (
                        <tr key={run.id} className="border-t border-slate-100">
                          <td className="py-1 font-mono">{run.started_at}</td>
                          <td className="py-1 font-mono">{run.finished_at ?? '-'}</td>
                          <td className="py-1">{run.outcome}</td>
                          <td className="py-1 text-red-600">{run.error ?? ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
