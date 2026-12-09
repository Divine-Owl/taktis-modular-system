import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { handleInboundWebhook } from '@/core/webhooks/in';

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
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
    return NextResponse.json(
      { error: { code: 'handler_failed', message: error instanceof Error ? error.message : 'unknown' } },
      { status: 500 },
    );
  }
}
