import type Database from 'better-sqlite3';
import type { ConversationPort, ConversationSummary } from '../../../core/ports/conversation';
import { ok } from '../../../core/ports/result';

/**
 * CB-09/CM-07: read-only view for CRM. The transcript link is the inbox thread
 * route, so a CRM timeline can jump straight to the conversation.
 */
export function createConversationPort(sqlite: Database.Database): ConversationPort {
  return {
    async listByParty(partyId, limit) {
      const rows = sqlite
        .prepare(
          `SELECT c.id, c.status, c.channel_id, c.last_message_at, c.created_at,
                  ch.channel AS channel_name,
                  (SELECT body FROM bot_messages WHERE conversation_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)
                    AS last_body
           FROM bot_conversations c
           JOIN bot_channels ch ON ch.id = c.channel_id
           WHERE c.party_id = ?
           ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id
           LIMIT ?`,
        )
        .all(partyId, limit) as Array<{
        id: string;
        status: string;
        channel_name: string;
        last_message_at: string | null;
        created_at: string;
        last_body: string | null;
      }>;
      const summaries: ConversationSummary[] = rows.map((row) => ({
        conversationId: row.id,
        channel: row.channel_name,
        resolved: row.status === 'resolved',
        lastMessageAt: row.last_message_at ?? row.created_at,
        lastMessagePreview: (row.last_body ?? '').slice(0, 120),
      }));
      return ok(summaries);
    },

    async transcriptLink(conversationId) {
      const exists = sqlite.prepare('SELECT 1 FROM bot_conversations WHERE id = ?').get(conversationId);
      if (!exists) return { ok: false, reason: 'conflict', message: 'conversation not found' };
      return ok({ url: `/chatbot/${conversationId}` });
    },
  };
}
