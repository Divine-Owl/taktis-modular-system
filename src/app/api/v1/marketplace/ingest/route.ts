import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { addonGate } from '@/core/license/guard';
import { hasAddon } from '@/core/license/license';
import { createCatalogPort, createPartyPort } from '@/core/parties/ports';
import { ingestMarketplaceOrder } from '@/modules/sales/marketplace';
import { clientIp, consume } from '@/core/http/ratelimit';
import { timingSafeEqual } from 'node:crypto';
import { requireModuleApi } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

/** SL-11 add-on: a server-to-server order push. Unlicensed means the route is absent. */
export async function POST(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('sales');
  if (blocked) return blocked;
  const gate = addonGate(hasAddon('SL-11'));
  if (!gate.ok) return NextResponse.json({ error: { code: gate.code } }, { status: gate.status });

  if (!consume(`webhook:marketplace:${clientIp(request)}`, 120, 60_000)) {
    return NextResponse.json({ error: { code: 'rate_limited' } }, { status: 429 });
  }

  const expected = process.env.MARKETPLACE_TOKEN ?? '';
  const token = request.headers.get('x-marketplace-token') ?? '';
  const provided = Buffer.from(token);
  const wanted = Buffer.from(expected);
  if (expected === '' || provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
    return NextResponse.json({ error: { code: 'forbidden' } }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: { code: 'invalid_json' } }, { status: 400 });
  }

  const db = getDatabase();
  const result = await ingestMarketplaceOrder(
    db,
    { catalog: createCatalogPort(db), party: createPartyPort(db) },
    { payload, actorUserId: 'marketplace' },
  );
  if (!result.ok) {
    return NextResponse.json({ error: { code: result.reason, message: result.message } }, { status: 400 });
  }
  return NextResponse.json(result.data, { status: 200 });
}
