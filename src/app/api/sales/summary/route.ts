import { NextResponse } from 'next/server';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { salesAccess } from '@/modules/sales/access';
import { salesTotals } from '@/modules/sales/reports';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const user = currentUser(request);
  const access = salesAccess(user?.role ?? null);
  if (!access.ok) {
    return NextResponse.json({ error: { code: access.code, message: access.message } }, { status: access.status });
  }
  return NextResponse.json(salesTotals(getDatabase()));
}
