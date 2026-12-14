import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import type { MessagingPort } from '../../core/ports/messaging';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { ConversationRow, MessageRow } from './schema';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function windowEndsAt(lastInboundAt: string): string {
  return new Date(new Date(lastInboundAt).getTime() + SERVICE_WINDOW_MS).toISOString();
}

/** CB-03: free-form only while the 24-hour window is open. At the boundary it is closed. */
export function isWindowOpen(conversation: Pick<ConversationRow, 'service_window_ends_at'>, now = new Date()): boolean {
  if (!conversation.service_window_ends_at) return false;
  return now.getTime() < new Date(conversation.service_window_ends_at).getTime();
}

export type ReplyInput =
  | { conversationId: string; body: string; template?: undefined; variables?: undefined }
  | { conversationId: string; template: string; variables?: Record<string, string>; body?: undefined };

export interface ReplyResult {
  message: MessageRow;
  freeForm: boolean;
}

/**
 * CB-03: free-form inside the window, approved template outside. A blocked
 * reply explains the rule, writes no message, and sends nothing. The transport
 * guard stays in Core; this module keeps its own conversation window so the
 * reason is specific to the thread.
 */
export function sendReply(
  sqlite: Database.Database,
  input: ReplyInput & { actorUserId: string; idempotencyKey: string; senderType?: 'agent' | 'bot' },
  messaging: MessagingPort,
  now = new Date(),
): PortResult<ReplyResult> {
  const conversation = sqlite.prepare('SELECT * FROM bot_conversations WHERE id = ?').get(input.conversationId) as
    | ConversationRow
    | undefined;
  if (!conversation) return fail('conflict', 'conversation not found');
  if (conversation.status === 'resolved') return fail('conflict', 'conversation is resolved; reopen it first');

  const freeForm = input.body !== undefined;
  if (freeForm) {
    const body = (input.body ?? '').trim();
    if (body === '') return fail('conflict', 'reply body is required');
    if (!isWindowOpen(conversation, now)) {
      return fail(
        'conflict',
        'free-form reply blocked: the 24-hour window closed; send an approved template instead',
      );
    }
  } else {
    if (input.template.trim() === '') return fail('conflict', 'template name is required');
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const sent = freeForm
      ? messaging.sendText(
          { to: conversation.customer_handle, body: (input.body ?? '').trim(), idempotencyKey: input.idempotencyKey },
          tx,
        )
      : messaging.sendTemplate(
          {
            to: conversation.customer_handle,
            template: input.template,
            variables: input.variables ?? {},
            idempotencyKey: input.idempotencyKey,
          },
          tx,
        );
    if (!sent.ok) {
      const reason =
        sent.reason === 'conflict'
          ? 'free-form reply blocked by the transport: the 24-hour window closed; send an approved template instead'
          : sent.message ?? sent.reason;
      return fail(sent.reason, reason);
    }

    const messageId = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO bot_messages
          (id, conversation_id, direction, sender_type, body, provider_message_id, core_message_id, status, source, created_at)
         VALUES (?, ?, 'outbound', ?, ?, NULL, ?, 'queued', ?, ?)`,
      )
      .run(
        messageId,
        conversation.id,
        input.senderType ?? 'agent',
        freeForm ? (input.body ?? '').trim() : `template:${input.template}`,
        sent.data.messageId,
        freeForm ? 'text' : 'template',
        ts,
      );
    tx.sqlite.prepare('UPDATE bot_conversations SET updated_at = ? WHERE id = ?').run(ts, conversation.id);
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: freeForm ? 'chatbot.reply.text' : 'chatbot.reply.template',
        entityType: 'conversation',
        entityId: conversation.id,
        metadata: { messageId, coreMessageId: sent.data.messageId },
      },
      now,
    );

    const message = tx.sqlite.prepare('SELECT * FROM bot_messages WHERE id = ?').get(messageId) as MessageRow;
    return ok({ message, freeForm });
  });
}
