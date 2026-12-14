import { NextResponse } from 'next/server';
import { requirePermission } from '@/core/auth/permissions';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { suggestProductNames } from '@/core/parties/prefixes';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const user = currentUser(request);
  if (!user) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'login required' } }, { status: 403 });
  }
  const guard = requirePermission(user.role, 'catalog.write');
  if (!guard.ok) {
    return NextResponse.json({ error: { code: guard.code, message: guard.message } }, { status: guard.status });
  }

  const params = new URL(request.url).searchParams;
  const q = params.get('q') ?? '';
  const supplierId = params.get('supplierId');

  return NextResponse.json(suggestProductNames(getDatabase(), { q, supplierId }));
}
