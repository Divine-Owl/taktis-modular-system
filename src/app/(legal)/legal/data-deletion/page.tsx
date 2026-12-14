import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Penghapusan Data — TAKTIS',
};

export default function DataDeletionPage() {
  return (
    <article className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 text-sm leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-[#0d1c2b] dark:text-slate-300">
      <header className="space-y-1 border-b border-slate-100 pb-4 dark:border-slate-800">
        <h1 className="text-2xl font-semibold text-[#0C2C49] dark:text-white">Permintaan Penghapusan Data</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">TAKTIS Data Deletion Procedure</p>
      </header>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">Cara Mengajukan Penghapusan Data</h2>
        <p>
          Untuk menghapus data pribadi, riwayat percakapan WhatsApp, atau catatan pelanggan dari sistem TAKTIS, kirimkan
          permintaan terverifikasi melalui email ke{' '}
          <a
            href="mailto:taktis.solution.plus.datadeletion@gmail.com?subject=Permintaan%20Penghapusan%20Data%20TAKTIS"
            className="text-[#1C737F] underline dark:text-[#58b9c5]"
          >
            taktis.solution.plus.datadeletion@gmail.com
          </a>{' '}
          dengan menyertakan nama bisnis, alamat email, atau nomor telepon yang terdaftar.
        </p>
        <p>
          Untuk instalasi <em>self-hosted</em>, administrator instansi juga dapat menghapus data secara langsung melalui
          pengelolaan basis data lokal dan pencadangan server masing-masing.
        </p>
      </section>
    </article>
  );
}
