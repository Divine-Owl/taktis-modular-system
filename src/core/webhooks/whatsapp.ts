import { createHmac, timingSafeEqual } from 'node:crypto';

export interface NormalizedInbound {
  accountRef: string;
  providerMessageId: string;
  fromHandle: string;
  customerName: string | null;
  text: string;
  occurredAt: string;
}

export interface NormalizeResult {
  messages: NormalizedInbound[];
  skipped: number;
  error?: string;
}

/**
 * Meta sends `X-Hub-Signature-256: sha256=<hex>` over the raw request body.
 * The comparison is constant time and a missing or malformed header fails.
 */
export function verifyWhatsAppSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header || secret === '') return false;
  const prefix = 'sha256=';
  if (!header.startsWith(prefix)) return false;
  const provided = header.slice(prefix.length);
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
}

/** Meta webhook verification handshake for GET. */
export function verifyWebhookToken(mode: string | null, token: string | null, expected: string): boolean {
  if (mode !== 'subscribe' || expected === '' || token === null) return false;
  const provided = Buffer.from(token);
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

type Loose = Record<string, unknown>;

function asRecord(value: unknown): Loose | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Loose) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Core owns provider parsing. The chatbot receives already-normalized text
 * messages and never reads the Meta envelope.
 */
export function normalizeWhatsAppInbound(payload: unknown): NormalizeResult {
  const root = asRecord(payload);
  if (!root) return { messages: [], skipped: 0, error: 'payload is not an object' };
  if (asString(root.object) !== 'whatsapp_business_account') {
    return { messages: [], skipped: 0, error: 'unexpected whatsapp object' };
  }

  const messages: NormalizedInbound[] = [];
  let skipped = 0;
  for (const entry of asArray(root.entry)) {
    const entryRecord = asRecord(entry);
    if (!entryRecord) continue;
    for (const change of asArray(entryRecord.changes)) {
      const changeRecord = asRecord(change);
      if (!changeRecord) continue;
      const value = asRecord(changeRecord.value);
      if (!value) continue;
      const metadata = asRecord(value.metadata);
      const accountRef = asString(metadata?.phone_number_id);
      const contacts = asArray(value.contacts).map(asRecord).filter((row): row is Loose => row !== null);
      const names = new Map<string, string>();
      for (const contact of contacts) {
        const waId = asString(contact.wa_id);
        const profile = asRecord(contact.profile);
        const name = asString(profile?.name);
        if (waId && name) names.set(waId, name);
      }

      for (const rawMessage of asArray(value.messages)) {
        const message = asRecord(rawMessage);
        if (!message) {
          skipped += 1;
          continue;
        }
        const providerMessageId = asString(message.id);
        const fromHandle = asString(message.from);
        const timestamp = asString(message.timestamp);
        const type = asString(message.type);
        const text = asRecord(message.text);
        const body = asString(text?.body);
        if (!accountRef || !providerMessageId || !fromHandle || !timestamp || type !== 'text' || !body) {
          skipped += 1;
          continue;
        }
        const seconds = Number(timestamp);
        if (!Number.isFinite(seconds)) {
          skipped += 1;
          continue;
        }
        messages.push({
          accountRef,
          providerMessageId,
          fromHandle,
          customerName: names.get(fromHandle) ?? null,
          text: body,
          occurredAt: new Date(seconds * 1000).toISOString(),
        });
      }
    }
  }

  return { messages, skipped };
}
