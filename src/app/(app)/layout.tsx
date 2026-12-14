import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/AppShell';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { getEnabledNavItems } from '@/core/modules/registry';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) redirect('/login');
  const user = findSession(db, token);
  if (!user) redirect('/login');

  const nav = getEnabledNavItems(user.role).map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
  }));

  return (
    <AppShell nav={nav} userName={user.name} userRole={user.role}>
      {children}
    </AppShell>
  );
}
