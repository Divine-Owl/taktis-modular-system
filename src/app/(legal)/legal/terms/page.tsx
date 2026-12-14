import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Ketentuan Layanan — TAKTIS',
};

export default function TermsPage() {
  return (
    <article className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 text-sm leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-[#0d1c2b] dark:text-slate-300">
      <header className="space-y-1 border-b border-slate-100 pb-4 dark:border-slate-800">
        <h1 className="text-2xl font-semibold text-[#0C2C49] dark:text-white">Ketentuan Layanan &amp; Lisensi</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">Terakhir diperbarui: 14 Desember 2026</p>
      </header>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">1. Ruang Lingkup Lisensi</h2>
        <p>
          Setiap token lisensi TAKTIS berlaku untuk satu instalasi (<code>installId</code>) dan mengaktifkan modul serta
          add-on sesuai paket yang dibeli. Pembagian atau kloning token ke instalasi lain tanpa izin tidak diperkenankan.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">2. Kebijakan Pengembalian Dana &amp; Pembatalan</h2>
        <p>
          Pembatalan layanan pemeliharaan atau langganan dapat diajukan kapan saja sebelum siklus penagihan berikutnya
          melalui email ke{' '}
          <a href="mailto:taktis.solution@gmail.com" className="text-[#1C737F] underline dark:text-[#58b9c5]">
            taktis.solution@gmail.com
          </a>
          . Pengembalian dana untuk kegagalan aktivasi awal diproses dalam 7 hari kerja setelah verifikasi teknis.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">3. Hukum yang Berlaku</h2>
        <p>
          Ketentuan ini tunduk pada hukum Republik Indonesia. Identitas penyedia: TAKTIS, Jakarta, Indonesia
          (taktis.solution@gmail.com).
        </p>
      </section>
    </article>
  );
}
