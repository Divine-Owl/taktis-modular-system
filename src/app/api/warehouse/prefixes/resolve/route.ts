import { NextResponse } from 'next/server';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { resolveSupplierPrefix } from '@/core/parties/prefixes';
import { warehouseAccess } from '@/modules/warehouse/access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const user = currentUser(request);
  const access = warehouseAccess(user?.role ?? null);
  if (!access.ok) {
    return NextResponse.json({ error: { code: access.code, message: access.message } }, { status: access.status });
  }

  const sku = new URL(request.url).searchParams.get('sku')?.trim() ?? '';
  if (sku === '') {
    return NextResponse.json({ error: { code: 'bad_request', message: 'sku is required' } }, { status: 400 });
  }

  return NextResponse.json(resolveSupplierPrefix(getDatabase(), sku));
}
