import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { addonGate } from '@/core/license/guard';
import { hasAddon } from '@/core/license/license';
import { createPaymentPort } from '@/core/payments/gateway';
import { handleGatewayCallback } from '@/modules/sales/gateway';
import { clientIp, consume } from '@/core/http/ratelimit';
import { requireModuleApi } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

/** SL-07 add-on: the provider callback. Unlicensed means the route is absent. */
export async function POST(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('sales');
  if (blocked) return blocked;
  const gate = addonGate(hasAddon('SL-07'));
  if (!gate.ok) return NextResponse.json({ error: { code: gate.code } }, { status: gate.status });

  if (!consume(`webhook:payment:${clientIp(request)}`, 120, 60_000)) {
    return NextResponse.json({ error: { code: 'rate_limited' } }, { status: 429 });
  }

  const db = getDatabase();
  const rawBody = await request.text();
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const port = createPaymentPort({ secret: process.env.PAYMENT_GATEWAY_SECRET ?? '' });
  const result = await handleGatewayCallback(db, port, { headers, rawBody });
  if (!result.ok) {
    const status = result.reason === 'conflict' ? 400 : 503;
    return NextResponse.json({ error: { code: result.reason, message: result.message } }, { status });
  }
  return NextResponse.json(
    {
      chargeId: result.data.charge.id,
      status: result.data.charge.status,
      paymentId: result.data.paymentId,
      reconciled: result.data.reconciled,
    },
    { status: 200 },
  );
}
