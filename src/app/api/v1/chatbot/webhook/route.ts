import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { getCredentials } from '@/core/integrations/credentials';
import { createPartyPort } from '@/core/parties/ports';
import { normalizeWhatsAppInbound, verifyWebhookToken, verifyWhatsAppSignature } from '@/core/webhooks/whatsapp';
import { ingestInbound } from '@/modules/chatbot/channel';
import { clientIp, consume } from '@/core/http/ratelimit';
import { requireModuleApi } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function appSecret(sqlite: ReturnType<typeof getDatabase>): string {
  const credentials = getCredentials(sqlite, 'whatsapp');
  return credentials?.app_secret ?? process.env.WHATSAPP_APP_SECRET ?? '';
}

/** Meta webhook verification handshake. */
export async function GET(request: Request): Promise<Response> {
  const blocked = requireModuleApi('chatbot');
  if (blocked) return blocked;
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge') ?? '';
  const expected = process.env.WHATSAPP_VERIFY_TOKEN ?? '';
  if (!verifyWebhookToken(mode, token, expected)) {
    return new Response('forbidden', { status: 403 });
  }
  return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
}

export async function POST(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('chatbot');
  if (blocked) return blocked;
  if (!consume(`webhook:meta:${clientIp(request)}`, 120, 60_000)) {
    return NextResponse.json({ error: { code: 'rate_limited' } }, { status: 429 });
  }
  const db = getDatabase();
  const rawBody = await request.text();
  const signature = request.headers.get('x-hub-signature-256');
  if (!verifyWhatsAppSignature(rawBody, signature, appSecret(db))) {
    return NextResponse.json({ error: { code: 'bad_signature' } }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: { code: 'invalid_json' } }, { status: 400 });
  }

  const normalized = normalizeWhatsAppInbound(payload);
  if (normalized.error) {
    return NextResponse.json({ error: { code: 'unrecognized_payload', message: normalized.error } }, { status: 400 });
  }

  const parties = createPartyPort(db);
  const stored: string[] = [];
  for (const message of normalized.messages) {
    const result = await ingestInbound(db, message, parties);
    if (!result.ok) {
      console.error('[TAKTIS chatbot] ingest failed', result.reason);
      return NextResponse.json({ error: { code: 'ingest_failed' } }, { status: 500 });
    }
    stored.push(result.data.status);
  }

  return NextResponse.json({ received: stored.length, skipped: normalized.skipped, results: stored }, { status: 200 });
}
