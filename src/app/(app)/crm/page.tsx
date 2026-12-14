import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { crmAccess } from '@/modules/crm/access';
import { listProfiles, provisionCustomerProfiles } from '@/modules/crm/profiles';
import { STAGES, type Stage } from '@/modules/crm/schema';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function stageOf(value: string | undefined): Stage | undefined {
  return value && (STAGES as readonly string[]).includes(value) ? (value as Stage) : undefined;
}

export default async function CrmPage({ searchParams }: { searchParams: Promise<{ stage?: string }> }) {
  requireModulePage('crm');
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = crmAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Pelanggan</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const stage = stageOf(query.stage);
  provisionCustomerProfiles(db);
  const profiles = listProfiles(db, { stage });

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Pelanggan</h1>
          <p className="mt-1 text-sm text-slate-600">Pipeline, interaksi, dan tugas tindak lanjut.</p>
        </div>
        <Link href="/crm/import" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
          Impor kontak
        </Link>
      </header>

      <nav className="flex flex-wrap gap-2 text-sm">
        <Link
          href="/crm"
          className={`rounded border px-3 py-1 ${stage ? 'border-slate-300 text-slate-700' : 'border-slate-900 bg-slate-900 text-white'}`}
        >
          Semua
        </Link>
        {STAGES.map((value) => (
          <Link
            key={value}
            href={`/crm?stage=${value}`}
            className={`rounded border px-3 py-1 ${stage === value ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 text-slate-700'}`}
          >
            {value}
          </Link>
        ))}
      </nav>

      <section className="rounded border border-slate-200 bg-white">
        {profiles.length === 0 ? (
          <p className="px-3 py-4 text-sm text-slate-500">
            Belum ada pelanggan. Buat party bertipe customer di Core atau impor kontak.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {profiles.map((profile) => (
              <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div>
                  <Link href={`/crm/${profile.party_id}`} className="font-medium text-slate-900 underline">
                    {profile.name}
                  </Link>
                  <p className="mt-1 text-xs text-slate-500">
                    {profile.stage} · {profile.phone ?? 'tanpa telepon'}
                    {profile.source ? ` · ${profile.source}` : ''}
                    {profile.do_not_contact ? ' · jangan dihubungi' : ''}
                  </p>
                  {profile.tags.length > 0 ? (
                    <p className="mt-1 text-xs text-slate-400">{profile.tags.join(', ')}</p>
                  ) : null}
                </div>
                <Link href={`/crm/${profile.party_id}`} className="text-sm text-slate-700 underline">
                  Buka
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
