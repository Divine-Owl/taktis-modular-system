import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { MessagingPort } from '../ports/messaging';
import { fail, ok, type PortResult } from '../ports/result';
import type { Tx } from '../ports/tx';
import { enqueueOutbox } from '../outbox/outbox';

export const WINDOW_MS = 24 * 60 * 60 * 1000;

export interface MessageRow {
  id: string;
  channel: string;
  to_address: string;
  provider_message_id: string | null;
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
  cost_idr: number;
  direction: 'in' | 'out';
  body: string | null;
  idempotency_key: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export const WHATSAPP = 'whatsapp';

function findByIdempotency(sqlite: Database.Database, channel: string, key: string): MessageRow | null {
  return (
    (sqlite
      .prepare('SELECT * FROM core_messages WHERE channel = ? AND idempotency_key = ?')
      .get(channel, key) as MessageRow | undefined) ?? null
  );
}

export function withinWindow(sqlite: Database.Database, to: string, now = new Date()): boolean {
  const row = sqlite
    .prepare(
      "SELECT created_at FROM core_messages WHERE channel = ? AND direction = 'in' AND to_address = ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(WHATSAPP, to) as { created_at: string } | undefined;
  if (!row) return false;
  return now.getTime() - new Date(row.created_at).getTime() < WINDOW_MS;
}

export function recordInboundMessage(
  tx: Tx,
  input: { to: string; body: string | null; providerMessageId?: string | null; at?: Date },
): PortResult<{ messageId: string }> {
  const now = input.at ?? new Date();
  const id = randomUUID();
  try {
    tx.sqlite
      .prepare(
        `INSERT INTO core_messages (id, channel, to_address, provider_message_id, status, cost_idr, direction, body, idempotency_key, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'delivered', 0, 'in', ?, NULL, NULL, ?, ?)`,
      )
      .run(id, WHATSAPP, input.to, input.providerMessageId ?? null, input.body, now.toISOString(), now.toISOString());
    return ok({ messageId: id });
  } catch (error) {
    return fail('conflict', error instanceof Error ? error.message : 'inbound insert failed');
  }
}

function enqueueSend(tx: Tx, messageId: string, now: Date): void {
  const payload = {
    eventId: randomUUID(),
    event: 'messaging.send',
    version: 1,
    occurredAt: now.toISOString(),
    actorUserId: 'system',
    moduleId: 'core',
    data: { messageId },
  };
  tx.sqlite
    .prepare(
      `INSERT INTO core_outbox (id, event, target, payload, attempts, status, next_attempt_at, leased_until, last_error, created_at, updated_at)
       VALUES (?, 'messaging.send', ?, ?, 0, 'pending', ?, NULL, NULL, ?, ?)`,
    )
    .run(payload.eventId, WHATSAPP, JSON.stringify(payload), now.toISOString(), now.toISOString(), now.toISOString());
}

function queueMessage(
  tx: Tx,
  input: { to: string; body: string | null; idempotencyKey: string; kind: string },
  now: Date,
): PortResult<{ messageId: string }> {
  const existing = findByIdempotency(tx.sqlite, WHATSAPP, input.idempotencyKey);
  if (existing) return ok({ messageId: existing.id });

  const id = randomUUID();
  tx.sqlite
    .prepare(
      `INSERT INTO core_messages (id, channel, to_address, provider_message_id, status, cost_idr, direction, body, idempotency_key, error, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 'queued', 0, 'out', ?, ?, NULL, ?, ?)`,
    )
    .run(id, WHATSAPP, input.to, input.body, input.idempotencyKey, now.toISOString(), now.toISOString());
  enqueueSend(tx, id, now);
  return ok({ messageId: id });
}

export interface MessagingOptions {
  now?: () => Date;
}

export function createMessagingPort(sqlite: Database.Database, options: MessagingOptions = {}): MessagingPort {
  const clock = () => (options.now ? options.now() : new Date());

  return {
    sendText(input, tx: Tx) {
      const now = clock();
      if (!withinWindow(tx.sqlite, input.to, now)) {
        return fail('conflict', 'template required');
      }
      return queueMessage(tx, { to: input.to, body: input.body, idempotencyKey: input.idempotencyKey, kind: 'text' }, now);
    },
    sendTemplate(input, tx: Tx) {
      const now = clock();
      const body = JSON.stringify({ template: input.template, variables: input.variables });
      return queueMessage(tx, { to: input.to, body, idempotencyKey: input.idempotencyKey, kind: 'template' }, now);
    },
    sendMedia(input, tx: Tx) {
      const now = clock();
      if (!withinWindow(tx.sqlite, input.to, now)) {
        return fail('conflict', 'template required');
      }
      const body = JSON.stringify({ mediaId: input.mediaId, caption: input.caption ?? null });
      return queueMessage(tx, { to: input.to, body, idempotencyKey: input.idempotencyKey, kind: 'media' }, now);
    },
    async status(messageId) {
      const row = sqlite.prepare('SELECT status, error FROM core_messages WHERE id = ?').get(messageId) as
        | { status: MessageRow['status']; error: string | null }
        | undefined;
      if (!row) return fail('unavailable', `message ${messageId} not found`);
      return ok({ status: row.status, reason: row.error ?? undefined });
    },
  };
}

export function getMessage(sqlite: Database.Database, id: string): MessageRow | null {
  return (sqlite.prepare('SELECT * FROM core_messages WHERE id = ?').get(id) as MessageRow | undefined) ?? null;
}

export function markMessageFailed(sqlite: Database.Database, messageId: string, error: string): void {
  sqlite
    .prepare("UPDATE core_messages SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
    .run(error, new Date().toISOString(), messageId);
}
