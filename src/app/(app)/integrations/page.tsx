import { getDatabase } from '@/core/db/runtime';
import { getIntegration, getMaskedCredentials } from '@/core/integrations/credentials';
import { EmptyState } from '@/components/ui/EmptyState';

export const dynamic = 'force-dynamic';

const PROVIDERS = [
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'payments', label: 'Pembayaran' },
  { key: 'llm', label: 'LLM' },
];

export default function IntegrationsPage() {
  const db = getDatabase();
  const rows = PROVIDERS.map((provider) => ({
    ...provider,
    integration: getIntegration(db, provider.key),
    credentials: getMaskedCredentials(db, provider.key),
  }));

  return (
    <section className="space-y-6">
      <h1 className="text-xl font-semibold text-slate-900">Integrasi</h1>
      <p className="text-sm text-slate-600">Rahasia disimpan terenkripsi dan hanya ditampilkan dalam bentuk tersamar.</p>
      {rows.every((row) => !row.integration) ? (
        <EmptyState message="Belum ada integrasi" hint="Simpan kredensial penyedia lewat API." />
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-2">Penyedia</th>
              <th className="py-2">Status</th>
              <th className="py-2">Kredensial</th>
              <th className="py-2">Cek terakhir</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-slate-100">
                <td className="py-2">{row.label}</td>
                <td className="py-2">{row.integration?.status ?? 'unconfigured'}</td>
                <td className="py-2 font-mono text-xs">
                  {row.credentials ? Object.entries(row.credentials).map(([k, v]) => `${k}=${v}`).join(' ') : '-'}
                </td>
                <td className="py-2 font-mono text-xs">{row.integration?.last_check_at ?? '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
