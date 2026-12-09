import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { recordInboundMessage } from '../../core/messaging/messaging';
import type { PartyPort } from '../../core/ports/party';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { NormalizedInbound } from '../../core/webhooks/whatsapp';
import type { ChannelRow, ConversationRow, MessageRow } from './schema';

export function registerChannel(
  sqlite: Database.Database,
  input: { channel: 'whatsapp'; accountRef: string; webhookSecretRef?: string },
  now = new Date(),
): PortResult<{ channel: ChannelRow; created: boolean }> {
  const accountRef = input.accountRef.trim();
  if (accountRef === '') return fail('conflict', 'account ref is required');
  const existing = sqlite
    .prepare('SELECT * FROM bot_channels WHERE channel = ? AND account_ref = ?')
    .get(input.channel, accountRef) as ChannelRow | undefined;
  if (existing) return ok({ channel: existing, created: false });

  const ts = now.toISOString();
  const id = randomUUID();
  sqlite
    .prepare(
      `INSERT INTO bot_channels (id, channel, account_ref, status, webhook_secret_ref, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(id, input.channel, accountRef, (input.webhookSecretRef ?? '').trim(), ts, ts);
  const stored = sqlite.prepare('SELECT * FROM bot_channels WHERE id = ?').get(id) as ChannelRow;
  return ok({ channel: stored, created: true });
}

export function channelByAccount(sqlite: Database.Database, accountRef: string): ChannelRow | null {
  return (
    (sqlite
      .prepare("SELECT * FROM bot_channels WHERE channel = 'whatsapp' AND account_ref = ? AND status = 'active'")
      .get(accountRef) as ChannelRow | undefined) ?? null
  );
}

export function listChannels(sqlite: Database.Database): ChannelRow[] {
  return sqlite.prepare('SELECT * FROM bot_channels ORDER BY created_at, id').all() as ChannelRow[];
}

export function conversationById(sqlite: Database.Database, id: string): ConversationRow | null {
  return (sqlite.prepare('SELECT * FROM bot_conversations WHERE id = ?').get(id) as ConversationRow | undefined) ?? null;
}

export function messageByProviderId(sqlite: Database.Database, providerMessageId: string): MessageRow | null {
  return (
    (sqlite.prepare('SELECT * FROM bot_messages WHERE provider_message_id = ?').get(providerMessageId) as
      | MessageRow
      | undefined) ?? null
  );
}

export interface IngestResult {
  status: 'stored' | 'duplicate' | 'ignored';
  conversationId?: string;
  messageId?: string;
  partyId?: string | null;
  reason?: string;
}

/**
 * CB-01: one inbound message, stored once. The provider message id is the
 * dedupe key. An unknown account is ignored and logged, never guessed. The
 * conversation is linked to a Core party resolved or created through PartyPort.
 */
export async function ingestInbound(
  sqlite: Database.Database,
  input: NormalizedInbound,
  parties: PartyPort,
  now = new Date(),
): Promise<PortResult<IngestResult>> {
  if (input.providerMessageId.trim() === '') return fail('conflict', 'provider message id is required');
  if (input.text.trim() === '') return fail('conflict', 'message text is required');

  const channel = channelByAccount(sqlite, input.accountRef);
  if (!channel) {
    console.error(`[chatbot] unknown whatsapp account ${input.accountRef}; message ${input.providerMessageId} ignored`);
    return ok({ status: 'ignored', reason: `unknown channel account ${input.accountRef}` });
  }

  const duplicate = messageByProviderId(sqlite, input.providerMessageId);
  if (duplicate) {
    const conversation = conversationById(sqlite, duplicate.conversation_id);
    return ok({
      status: 'duplicate',
      conversationId: duplicate.conversation_id,
      messageId: duplicate.id,
      partyId: conversation?.party_id ?? null,
    });
  }

  const resolved = await parties.resolve({ phone: input.fromHandle });
  if (!resolved.ok) return resolved as PortResult<never>;

  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const existing = tx.sqlite
        .prepare('SELECT * FROM bot_conversations WHERE channel_id = ? AND customer_handle = ?')
        .get(channel.id, input.fromHandle) as ConversationRow | undefined;

      let conversation = existing;
      if (!conversation) {
        const conversationId = randomUUID();
        tx.sqlite
          .prepare(
            `INSERT INTO bot_conversations
              (id, channel_id, party_id, customer_handle, status, assigned_user_id, last_message_at, service_window_ends_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'bot', NULL, ?, ?, ?, ?)`,
          )
          .run(conversationId, channel.id, resolved.data?.partyId ?? null, input.fromHandle, input.occurredAt, null, ts, ts);
        conversation = conversationById(tx.sqlite, conversationId) as ConversationRow;
      }

      let partyId = conversation.party_id ?? resolved.data?.partyId ?? null;
      if (!partyId) {
        const created = parties.create(
          {
            name: input.customerName ?? input.fromHandle,
            phone: input.fromHandle,
            type: 'customer',
            source: 'whatsapp',
          },
          tx,
        );
        if (!created.ok) return created as PortResult<never>;
        partyId = created.data.partyId;
        tx.sqlite
          .prepare('UPDATE bot_conversations SET party_id = ?, updated_at = ? WHERE id = ?')
          .run(partyId, ts, conversation.id);
      }

      const windowEnds = new Date(new Date(input.occurredAt).getTime() + 24 * 60 * 60 * 1000).toISOString();
      tx.sqlite
        .prepare(
          `UPDATE bot_conversations
           SET status = CASE WHEN status = 'resolved' THEN 'bot' ELSE status END,
               party_id = ?,
               last_message_at = ?,
               service_window_ends_at = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(partyId, input.occurredAt, windowEnds, ts, conversation.id);

      const messageId = randomUUID();
      tx.sqlite
        .prepare(
          `INSERT INTO bot_messages
            (id, conversation_id, direction, sender_type, body, provider_message_id, status, source, created_at)
           VALUES (?, ?, 'inbound', 'customer', ?, ?, 'received', 'provider', ?)`,
        )
        .run(messageId, conversation.id, input.text.trim(), input.providerMessageId, ts);

      // Core transport keeps its own window from core_messages; record the same
      // inbound there so a free-form reply passes the transport guard.
      const recorded = recordInboundMessage(tx, {
        to: input.fromHandle,
        body: input.text.trim(),
        providerMessageId: input.providerMessageId,
        at: new Date(input.occurredAt),
      });
      if (!recorded.ok) return recorded as PortResult<never>;

      return ok({ status: 'stored', conversationId: conversation.id, messageId, partyId });
    });
  } catch (error) {
    const raced = messageByProviderId(sqlite, input.providerMessageId);
    if (raced) {
      return ok({
        status: 'duplicate',
        conversationId: raced.conversation_id,
        messageId: raced.id,
        partyId: conversationById(sqlite, raced.conversation_id)?.party_id ?? null,
      });
    }
    return fail('conflict', error instanceof Error ? error.message : 'inbound ingest failed');
  }
}
