import Link from 'next/link';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import type { Role } from '@/core/auth/permissions';
import { getDatabase } from '@/core/db/runtime';
import { getEnabledNavItems } from '@/core/modules/registry';

export const dynamic = 'force-dynamic';

async function loadRole(): Promise<Role> {
  let role: Role = 'owner';
  try {
    const db = getDatabase();
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (token) {
      const user = findSession(db, token);
      if (user) role = user.role;
    }
  } catch {
    role = 'owner';
  }
  return role;
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const role = await loadRole();
  const nav = getEnabledNavItems(role);

  return (
    <div className="min-h-screen bg-slate-50">
      <header data-print="hide" className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
          <Link href="/" className="font-semibold text-slate-900">
            TAKTIS
          </Link>
          <nav className="flex flex-wrap gap-4 text-sm text-slate-600">
            {nav.map((item) => (
              <Link key={item.key} href={item.href} className="hover:text-slate-900">
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
