import { NextResponse } from 'next/server';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { warehouseAccess } from '@/modules/warehouse/access';
import { stockValuation, totalValue } from '@/modules/warehouse/reports';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const user = currentUser(request);
  const access = warehouseAccess(user?.role ?? null);
  if (!access.ok) {
    return NextResponse.json({ error: { code: access.code, message: access.message } }, { status: access.status });
  }
  const rows = stockValuation(getDatabase());
  return NextResponse.json({ rows, totalValueIdr: totalValue(rows) });
}
