import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { crmAccess } from '@/modules/crm/access';
import { importContacts } from '@/modules/crm/import';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function run(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/crm/import?error=login%20required');

  const result = importContacts(
    db,
    {
      csv: String(formData.get('csv') ?? ''),
      dryRun: formData.get('dryRun') === 'on',
      strict: formData.get('strict') === 'on',
      actorUserId: session.id,
    },
    new Date(),
  );
  revalidatePath('/crm');
  if (!result.ok) redirect(`/crm/import?error=${encodeURIComponent(result.message ?? 'impor gagal')}`);
  const data = result.data;
  redirect(
    `/crm/import?created=${data.created}&duplicates=${data.duplicates}&errors=${data.errors}&dryRun=${data.dryRun ? 1 : 0}`,
  );
}

export default async function CrmImportPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; created?: string; duplicates?: string; errors?: string; dryRun?: string }>;
}) {
  requireModulePage('crm');
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = crmAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Impor kontak</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  return (
    <section className="max-w-2xl space-y-6">
      <header>
        <p className="text-sm text-slate-500">
          <Link href="/crm" className="underline">
            Pelanggan
          </Link>{' '}
          / Impor kontak
        </p>
        <h1 className="mt-1 text-xl font-semibold text-slate-900">Impor kontak</h1>
        <p className="mt-1 text-sm text-slate-600">
          Dua kolom: name dan phone. Nomor dinormalisasi; duplikat dilaporkan, bukan dibuat ulang.
        </p>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}
      {query.created !== undefined ? (
        <p className="rounded border border-slate-200 bg-white p-3 text-sm text-slate-700">
          {query.dryRun === '1' ? 'Pratinjau. ' : 'Selesai. '}
          {query.created} dibuat · {query.duplicates} duplikat · {query.errors} error
        </p>
      ) : null}

      <form action={run} className="space-y-3 rounded border border-slate-200 bg-white p-4 text-sm">
        <label className="block">
          <span className="text-slate-700">CSV</span>
          <textarea
            name="csv"
            rows={10}
            required
            defaultValue={'name,phone\nBudi,081234567890\nSari,081298765432'}
            className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-mono text-xs"
          />
        </label>
        <label className="flex items-center gap-2">
          <input name="dryRun" type="checkbox" defaultChecked />
          <span className="text-slate-700">Pratinjau saja, jangan menulis</span>
        </label>
        <label className="flex items-center gap-2">
          <input name="strict" type="checkbox" />
          <span className="text-slate-700">Batalkan semua bila ada satu baris error</span>
        </label>
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
          Proses
        </button>
      </form>
    </section>
  );
}
