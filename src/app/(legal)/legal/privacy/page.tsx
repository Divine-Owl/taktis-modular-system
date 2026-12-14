import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Kebijakan Privasi — TAKTIS',
};

export default function PrivacyPolicyPage() {
  return (
    <article className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 text-sm leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-[#0d1c2b] dark:text-slate-300">
      <header className="space-y-1 border-b border-slate-100 pb-4 dark:border-slate-800">
        <h1 className="text-2xl font-semibold text-[#0C2C49] dark:text-white">Kebijakan Privasi</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">Terakhir diperbarui: 14 Desember 2026</p>
      </header>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">1. Pengelola Data &amp; Arsitektur</h2>
        <p>
          TAKTIS Modular System dioperasikan secara <em>self-hosted</em> pada server milik klien. Data operasional
          (produk, stok, pesanan, pelanggan/pemasok, akun staf, dan berkas) disimpan secara lokal pada basis data SQLite
          di volume server instalasi Anda.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">2. Data yang Diproses</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Identitas akun staf (nama, email, peran, log sesi, dan jejak audit aktivitas).</li>
          <li>Data mitra bisnis dan pelanggan (nama, nomor telepon, email, alamat, serta riwayat transaksi/interaksi).</li>
          <li>Cookie sesi esensial (<code>HttpOnly</code>, <code>SameSite=Lax</code>) semata-mata untuk autentikasi. Sistem ini tidak menggunakan cookie pelacakan iklan.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">3. Penggunaan AI &amp; Pemroses Pihak Ketiga</h2>
        <p>
          Apabila add-on AI diaktifkan, teks pertanyaan pelanggan atau draf konten dapat dikirim ke penyedia model AI
          yang dikonfigurasi oleh admin (misalnya Groq / endpoint kompatibel OpenAI). Jika integrasi WhatsApp Cloud API
          (Meta) diaktifkan, pesan keluar dan masuk diproses melalui infrastruktur Meta sesuai kebijakan masing-masing
          penyedia.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-[#0C2C49] dark:text-white">4. Retensi, Hak Pengguna &amp; Kontak</h2>
        <p>
          Anda berhak mengakses, mengekspor, memperbaiki, atau meminta penghapusan data pribadi Anda. Untuk pertanyaan
          privasi atau permintaan penghapusan data terkait layanan TAKTIS, hubungi{' '}
          <a href="mailto:taktis.solution@gmail.com" className="text-[#1C737F] underline dark:text-[#58b9c5]">
            taktis.solution@gmail.com
          </a>
          .
        </p>
      </section>
    </article>
  );
}
