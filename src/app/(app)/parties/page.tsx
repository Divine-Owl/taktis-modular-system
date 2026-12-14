import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requirePermission } from '@/core/auth/permissions';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { writeGuard } from '@/core/license/guard';
import { getDatabase } from '@/core/db/runtime';
import { createParty, listParties, type PartyType } from '@/core/parties/parties';
import { EmptyState } from '@/components/ui/EmptyState';

export const dynamic = 'force-dynamic';

function parsePartyType(raw: FormDataEntryValue | null): PartyType {
  if (raw === 'supplier' || raw === 'both' || raw === 'customer') return raw;
  return 'customer';
}

async function create(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) redirect('/login');
  const guard = requirePermission(session.role, 'parties.write');
  if (!guard.ok) redirect('/parties');
  const writable = writeGuard();
  if (!writable.ok) redirect('/parties');
  createParty(db, {
    name: String(formData.get('name') ?? ''),
    phone: String(formData.get('phone') ?? '') || null,
    email: String(formData.get('email') ?? '') || null,
    type: parsePartyType(formData.get('type')),
  });
  revalidatePath('/parties');
}

export default function PartiesPage() {
  const parties = listParties(getDatabase());
  return (
    <section className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Pelanggan dan Pemasok</h1>

      <form action={create} className="grid gap-3 rounded border border-slate-200 bg-white p-4 sm:grid-cols-5">
        <input name="name" placeholder="Nama" required className="rounded border border-slate-300 px-3 py-2" />
        <select name="type" defaultValue="customer" className="rounded border border-slate-300 px-3 py-2">
          <option value="customer">Pelanggan</option>
          <option value="supplier">Pemasok</option>
          <option value="both">Keduanya</option>
        </select>
        <input name="phone" placeholder="Telepon" className="rounded border border-slate-300 px-3 py-2" />
        <input name="email" placeholder="Email" type="email" className="rounded border border-slate-300 px-3 py-2" />
        <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-white">Tambah</button>
      </form>

      {parties.length === 0 ? (
        <EmptyState message="Belum ada kontak" hint="Tambahkan pelanggan atau pemasok pertama." />
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-2">Nama</th>
              <th className="py-2">Telepon</th>
              <th className="py-2">Email</th>
              <th className="py-2">Tipe</th>
            </tr>
          </thead>
          <tbody>
            {parties.map((party) => (
              <tr key={party.id} className="border-b border-slate-100">
                <td className="py-2">{party.name}</td>
                <td className="py-2 font-mono text-xs">{party.phone ?? '-'}</td>
                <td className="py-2">{party.email ?? '-'}</td>
                <td className="py-2">{party.type}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
