import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../db/tx';

export interface WebhookContext {
  sqlite: Database.Database;
  provider: string;
  payload: unknown;
  rawBody: string;
}

export type WebhookHandler = (context: WebhookContext) => unknown;

const handlers = new Map<string, WebhookHandler>();

export function registerWebhookHandler(provider: string, handler: WebhookHandler): void {
  handlers.set(provider, handler);
}

export function clearWebhookHandlers(): void {
  handlers.clear();
}

export interface WebhookResult {
  status: number;
  response: unknown;
  replayed: boolean;
}

interface WebhookRow {
  id: string;
  response: string | null;
}

function findStored(sqlite: Database.Database, key: string): WebhookRow | null {
  return (sqlite.prepare('SELECT id, response FROM core_webhooks_in WHERE idempotency_key = ?').get(key) as WebhookRow | undefined) ?? null;
}

/**
 * Runs a provider handler once per idempotency key. A replay returns the stored
 * response and does not call the handler or write anything again.
 */
export function handleInboundWebhook(
  sqlite: Database.Database,
  input: { provider: string; idempotencyKey: string; rawBody: string },
  now = new Date(),
): WebhookResult {
  if (input.idempotencyKey.trim() === '') throw new Error('idempotency key is required');
  const handler = handlers.get(input.provider);
  if (!handler) return { status: 404, response: { error: 'unknown provider' }, replayed: false };

  const existing = findStored(sqlite, input.idempotencyKey);
  if (existing) {
    return { status: 200, response: existing.response ? JSON.parse(existing.response) : null, replayed: true };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(input.rawBody);
  } catch {
    return { status: 400, response: { error: 'invalid json' }, replayed: false };
  }

  const response = handler({ sqlite, provider: input.provider, payload, rawBody: input.rawBody });
  const payloadHash = createHash('sha256').update(input.rawBody).digest('hex');

  try {
    withTx(sqlite, (tx) => {
      tx.sqlite
        .prepare(
          `INSERT INTO core_webhooks_in (id, provider, provider_event_id, idempotency_key, payload_hash, response, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          input.provider,
          null,
          input.idempotencyKey,
          payloadHash,
          JSON.stringify(response ?? null),
          now.toISOString(),
        );
    });
  } catch (error) {
    const raced = findStored(sqlite, input.idempotencyKey);
    if (raced) return { status: 200, response: raced.response ? JSON.parse(raced.response) : null, replayed: true };
    throw error;
  }

  return { status: 200, response, replayed: false };
}

export function webhookRowCount(sqlite: Database.Database, key: string): number {
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM core_webhooks_in WHERE idempotency_key = ?').get(key) as { n: number }).n;
}
