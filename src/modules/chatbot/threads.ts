import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { randomUUID } from 'node:crypto';
import type { ConversationRow, ConversationStatus, MessageRow } from './schema';

export interface ConversationView extends ConversationRow {
  channel: string;
  account_ref: string;
  party_name: string | null;
  last_message_preview: string | null;
  message_count: number;
}

function viewOf(sqlite: Database.Database, row: ConversationRow): ConversationView {
  const channel = sqlite.prepare('SELECT channel, account_ref FROM bot_channels WHERE id = ?').get(row.channel_id) as
    | { channel: string; account_ref: string }
    | undefined;
  const party = row.party_id
    ? (sqlite.prepare('SELECT name FROM core_parties WHERE id = ?').get(row.party_id) as { name: string } | undefined)
    : undefined;
  const last = sqlite
    .prepare('SELECT body FROM bot_messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
    .get(row.id) as { body: string } | undefined;
  const count = (
    sqlite.prepare('SELECT COUNT(*) AS n FROM bot_messages WHERE conversation_id = ?').get(row.id) as { n: number }
  ).n;
  return {
    ...row,
    channel: channel?.channel ?? '',
    account_ref: channel?.account_ref ?? '',
    party_name: party?.name ?? null,
    last_message_preview: last?.body.slice(0, 120) ?? null,
    message_count: count,
  };
}

export function conversationView(sqlite: Database.Database, conversationId: string): ConversationView | null {
  const row = sqlite.prepare('SELECT * FROM bot_conversations WHERE id = ?').get(conversationId) as
    | ConversationRow
    | undefined;
  return row ? viewOf(sqlite, row) : null;
}

export function listConversations(
  sqlite: Database.Database,
  filter: { status?: ConversationStatus; limit?: number } = {},
): ConversationView[] {
  const rows = sqlite
    .prepare(
      `SELECT * FROM bot_conversations
       ${filter.status ? 'WHERE status = ?' : ''}
       ORDER BY COALESCE(last_message_at, created_at) DESC, id
       LIMIT ?`,
    )
    .all(...(filter.status ? [filter.status, filter.limit ?? 100] : [filter.limit ?? 100])) as ConversationRow[];
  return rows.map((row) => viewOf(sqlite, row));
}

export interface MessageWithDelivery extends MessageRow {
  delivery_status: string;
  delivery_error: string | null;
}

/** Oldest first: the thread reads like a conversation. */
export function conversationMessages(
  sqlite: Database.Database,
  conversationId: string,
  limit = 500,
): MessageWithDelivery[] {
  return sqlite
    .prepare(
      `SELECT bm.*,
              COALESCE(cm.status, bm.status) AS delivery_status,
              cm.error AS delivery_error
       FROM bot_messages bm
       LEFT JOIN core_messages cm ON cm.id = bm.core_message_id
       WHERE bm.conversation_id = ?
       ORDER BY bm.created_at, bm.id
       LIMIT ?`,
    )
    .all(conversationId, limit) as MessageWithDelivery[];
}

export function conversationByParty(
  sqlite: Database.Database,
  partyId: string,
  limit = 50,
): ConversationRow[] {
  return sqlite
    .prepare('SELECT * FROM bot_conversations WHERE party_id = ? ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT ?')
    .all(partyId, limit) as ConversationRow[];
}

export interface StatusChange {
  conversation: ConversationView;
  from: ConversationStatus;
  to: ConversationStatus;
}

/**
 * CB-02: the three states are fixed. Reopening a resolved thread writes status
 * bot on the same row; it never creates a second thread for one handle.
 */
export function setConversationStatus(
  sqlite: Database.Database,
  input: { conversationId: string; status: ConversationStatus | string; actorUserId: string; assignedUserId?: string | null },
  now = new Date(),
): PortResult<StatusChange> {
  const row = sqlite.prepare('SELECT * FROM bot_conversations WHERE id = ?').get(input.conversationId) as
    | ConversationRow
    | undefined;
  if (!row) return fail('conflict', 'conversation not found');
  if (input.status !== 'bot' && input.status !== 'needs_human' && input.status !== 'resolved') {
    return fail('conflict', `unknown conversation status: ${input.status}`);
  }
  if (row.status === input.status) return fail('conflict', `conversation is already ${input.status}`);

  const from = row.status;
  const to = input.status;
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare('UPDATE bot_conversations SET status = ?, assigned_user_id = ?, updated_at = ? WHERE id = ?')
      .run(to, input.assignedUserId === undefined ? row.assigned_user_id : input.assignedUserId, ts, row.id);
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.conversation.status',
        entityType: 'conversation',
        entityId: row.id,
        metadata: { from, to },
      },
      now,
    );
    if (to === 'resolved') {
      enqueueOutbox(
        tx,
        makeEnvelope({
          event: 'chatbot.conversation.resolved',
          data: { conversationId: row.id, partyId: row.party_id },
          moduleId: 'chatbot',
          actorUserId: input.actorUserId,
          eventId: randomUUID(),
          occurredAt: ts,
        }),
        'bus',
        now,
      );
    }
    const updated = conversationView(tx.sqlite, row.id);
    if (!updated) return fail('conflict', 'conversation was not stored');
    return ok({ conversation: updated, from, to });
  });
}

export function markNeedsHuman(
  sqlite: Database.Database,
  input: { conversationId: string; actorUserId: string; assignedUserId?: string | null },
  now = new Date(),
): PortResult<StatusChange> {
  return setConversationStatus(sqlite, { ...input, status: 'needs_human' }, now);
}
