import Link from 'next/link';
import type { ReactNode } from 'react';

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0C2C49] dark:bg-[#08131e] dark:text-slate-100">
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0d1c2b]">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3">
          <Link
            href="/login"
            className="font-semibold tracking-tight text-[#0C2C49] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C737F] dark:text-white"
          >
            TAKTIS
          </Link>
          <nav aria-label="Legal navigation" className="flex flex-wrap gap-4 text-sm text-slate-600 dark:text-slate-300">
            <Link href="/legal/privacy" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Privasi
            </Link>
            <Link href="/legal/terms" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Ketentuan
            </Link>
            <Link href="/legal/data-deletion" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Hapus Data
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-4xl px-4 py-8">{children}</main>
      <footer className="border-t border-slate-200 bg-white py-6 text-xs text-slate-600 dark:border-slate-800 dark:bg-[#0d1c2b] dark:text-slate-400">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4">
          <p>TAKTIS · Jakarta, Indonesia · taktis.solution@gmail.com</p>
          <p>Self-hosted B2B Operational Suite</p>
        </div>
      </footer>
    </div>
  );
}
