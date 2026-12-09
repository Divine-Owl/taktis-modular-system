import { revalidatePath } from 'next/cache';
import { getDatabase } from '@/core/db/runtime';
import { getSettings, updateSettings } from '@/core/settings/settings';

export const dynamic = 'force-dynamic';

async function save(formData: FormData): Promise<void> {
  'use server';
  const name = String(formData.get('name') ?? '').trim();
  const timezone = String(formData.get('timezone') ?? '').trim();
  const taxRateBp = Number(formData.get('taxRateBp') ?? 0);
  updateSettings(getDatabase(), {
    name,
    timezone,
    taxRateBp,
    address: String(formData.get('address') ?? '') || null,
    phone: String(formData.get('phone') ?? '') || null,
    receiptHeader: String(formData.get('receiptHeader') ?? '') || null,
  });
  revalidatePath('/settings');
}

export default function SettingsPage() {
  const settings = getSettings(getDatabase());
  return (
    <section className="max-w-xl space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Pengaturan Usaha</h1>
      <form action={save} className="space-y-3">
        <label className="block text-sm text-slate-700">
          Nama usaha
          <input name="name" defaultValue={settings.name} required className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-slate-700">
          Alamat
          <textarea name="address" defaultValue={settings.address ?? ''} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-slate-700">
          Telepon
          <input name="phone" defaultValue={settings.phone ?? ''} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-slate-700">
          Zona waktu
          <input name="timezone" defaultValue={settings.timezone} required className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-slate-700">
          Pajak (basis poin, 1100 = 11%)
          <input name="taxRateBp" type="number" min={0} max={10000} defaultValue={settings.tax_rate_bp} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <label className="block text-sm text-slate-700">
          Kepala struk
          <input name="receiptHeader" defaultValue={settings.receipt_header ?? ''} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
        </label>
        <button type="submit" className="rounded bg-slate-900 px-4 py-2 text-white">
          Simpan
        </button>
      </form>
    </section>
  );
}
