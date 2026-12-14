import { getDatabase } from '@/core/db/runtime';
import { getEnabledModules, getEnabledWidgets } from '@/core/modules/registry';
import { CORE_VERSION } from '@/core/license/public-key';
import { EmptyState } from '@/components/ui/EmptyState';

export const dynamic = 'force-dynamic';

export default function DashboardPage() {
  const db = getDatabase();
  const enabled = getEnabledModules();
  const cards = getEnabledWidgets(db);

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Ringkasan</h1>
        <p className="mt-1 text-sm text-slate-600">
          Core {CORE_VERSION} · {enabled.length} modul terpasang
        </p>
      </header>

      {cards.length === 0 ? (
        <EmptyState
          message="Belum ada modul terpasang"
          hint="Setiap modul menyumbang satu kartu ringkasan lewat manifest-nya."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((card) => (
            <a
              key={card.moduleId}
              href={card.href}
              className="rounded border border-slate-200 bg-white p-5 transition hover:border-slate-400"
            >
              <span className="text-xs font-mono font-semibold uppercase tracking-wide text-slate-500">
                {card.name}
              </span>
              <h2 className="mt-2 text-lg font-medium text-slate-900">{card.label}</h2>
              <p className="mt-1 text-sm text-slate-600">{card.summary}</p>
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
