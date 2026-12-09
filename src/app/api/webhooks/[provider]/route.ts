import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { handleInboundWebhook } from '@/core/webhooks/in';
import { clientIp, consume } from '@/core/http/ratelimit';

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  if (!consume(`webhook:${clientIp(request)}`, 120, 60_000)) {
    return NextResponse.json({ error: { code: 'rate_limited' } }, { status: 429 });
  }

  const { provider } = await context.params;
  const key = request.headers.get('x-idempotency-key');
  if (!key) {
    return NextResponse.json({ error: { code: 'missing_idempotency_key' } }, { status: 400 });
  }

  const rawBody = await request.text();
  try {
    const result = handleInboundWebhook(getDatabase(), { provider, idempotencyKey: key, rawBody });
    return NextResponse.json(result.response, { status: result.status, headers: { 'x-replayed': String(result.replayed) } });
  } catch (error) {
    console.error('[TAKTIS webhook] handler failed', error);
    return NextResponse.json({ error: { code: 'handler_failed' } }, { status: 500 });
  }
}
