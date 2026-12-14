'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { Menu, X, LogOut } from 'lucide-react';

export interface ShellNavItem {
  key: string;
  label: string;
  href: string;
}

export function AppShell({
  nav,
  userName,
  userRole,
  children,
}: {
  nav: ShellNavItem[];
  userName: string;
  userRole: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] text-[#0C2C49] dark:bg-[#08131e] dark:text-slate-100">
      <header
        data-print="hide"
        className="sticky top-0 z-30 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0d1c2b]"
      >
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label={mobileOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
              aria-expanded={mobileOpen}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 md:hidden dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <Link
              href="/"
              className="flex items-center gap-2 font-semibold tracking-tight text-[#0C2C49] dark:text-white"
            >
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[#1C737F] text-xs font-bold text-white">
                T
              </span>
              <span>TAKTIS</span>
            </Link>
          </div>

          <nav aria-label="Navigasi utama" className="hidden flex-wrap items-center gap-1 md:flex">
            {nav.map((item) => {
              const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(`${item.href}/`));
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  className={`rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#1C737F] text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-[#0C2C49] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            <span className="hidden text-xs text-slate-600 sm:inline dark:text-slate-300">
              {userName} ({userRole})
            </span>
            <button
              type="button"
              onClick={logout}
              title="Keluar"
              aria-label="Keluar"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Keluar</span>
            </button>
          </div>
        </div>

        {mobileOpen ? (
          <nav
            aria-label="Navigasi seluler"
            className="border-t border-slate-200 bg-white px-4 py-3 md:hidden dark:border-slate-800 dark:bg-[#0d1c2b]"
          >
            <div className="grid gap-1">
              {nav.map((item) => {
                const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(`${item.href}/`));
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex min-h-[44px] items-center rounded-md px-3 py-2 text-sm font-medium ${
                      active
                        ? 'bg-[#1C737F] text-white'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          </nav>
        ) : null}
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>

      <footer
        data-print="hide"
        className="border-t border-slate-200 bg-white py-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-[#0d1c2b] dark:text-slate-400"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4">
          <p>TAKTIS · Jakarta, Indonesia · taktis.solution@gmail.com</p>
          <div className="flex flex-wrap gap-4">
            <Link href="/legal/privacy" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Privasi
            </Link>
            <Link href="/legal/terms" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Ketentuan
            </Link>
            <Link href="/legal/data-deletion" className="hover:text-[#1C737F] dark:hover:text-[#58b9c5]">
              Hapus Data
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
