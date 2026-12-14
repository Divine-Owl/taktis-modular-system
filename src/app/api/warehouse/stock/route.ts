import { NextResponse } from 'next/server';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { warehouseAccess } from '@/modules/warehouse/access';
import { stockTotals, stockValuation } from '@/modules/warehouse/reports';
import { requireModuleApi } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;

function parseLimit(raw: string | null): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return DEFAULT_LIMIT;
  return Math.min(value, MAX_LIMIT);
}

export async function GET(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('warehouse');
  if (blocked) return blocked;
  const user = currentUser(request);
  const access = warehouseAccess(user?.role ?? null);
  if (!access.ok) {
    return NextResponse.json({ error: { code: access.code, message: access.message } }, { status: access.status });
  }
  const sqlite = getDatabase();
  const limit = parseLimit(new URL(request.url).searchParams.get('limit'));
  const totals = stockTotals(sqlite);
  const rows = stockValuation(sqlite, undefined, limit);
  return NextResponse.json({
    rows,
    limit,
    total: totals.rows,
    truncated: totals.rows > rows.length,
    totalValueIdr: totals.valueIdr,
  });
}
