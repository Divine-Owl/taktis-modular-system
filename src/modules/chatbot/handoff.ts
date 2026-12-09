import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import type { NotificationPort } from '../../core/ports/notification';
import { ok, type PortResult } from '../../core/ports/result';
import { answerQuestion, type AnswerPorts } from './answers';
import { matchFaq, recordFaqHit } from './faq';
import type { ConversationRow } from './schema';
import { conversationById } from './channel';
import { setConversationStatus } from './threads';
import { recordUnknown } from './unknown';

export interface ResolveInput {
  conversationId: string;
  question: string;
  actorUserId: string;
  notifications: NotificationPort;
}

export interface ResolveResult {
  status: 'faq' | 'answer' | 'handoff';
  answer: string;
  source: string;
  faqId: string | null;
  conversationId: string;
}

/**
 * CB-06: FAQ first, then a business-data answer, then handoff. Handoff means
 * needs human, one owner alert, one event, and an unknown candidate. A thread
 * already waiting for a human is not alerted again.
 */
export async function resolveInbound(
  sqlite: Database.Database,
  input: ResolveInput,
  ports: AnswerPorts,
  now = new Date(),
): Promise<PortResult<ResolveResult>> {
  const conversation = conversationById(sqlite, input.conversationId);
  if (!conversation) return { ok: false, reason: 'conflict', message: 'conversation not found' };

  const faq = matchFaq(sqlite, input.question);
  if (faq) {
    recordFaqHit(sqlite, faq.faq.id);
    return ok({
      status: 'faq',
      answer: faq.faq.answer_text,
      source: `FAQ ${faq.faq.id}`,
      faqId: faq.faq.id,
      conversationId: conversation.id,
    });
  }

  const answer = await answerQuestion(sqlite, input.question, { partyId: conversation.party_id }, ports);
  if (!answer.ok) return answer;
  if (answer.data.kind !== 'unknown') {
    return ok({
      status: 'answer',
      answer: answer.data.answer,
      source: answer.data.source,
      faqId: null,
      conversationId: conversation.id,
    });
  }

  const unknown = recordUnknown(sqlite, { question: input.question, conversationId: conversation.id }, now);
  const handoff = await requestHandoff(
    sqlite,
    {
      conversationId: conversation.id,
      question: input.question,
      actorUserId: input.actorUserId,
      notifications: input.notifications,
    },
    now,
  );
  if (!handoff.ok) return handoff;
  return ok({
    status: 'handoff',
    answer:
      'Pertanyaan ini belum bisa dijawab otomatis. Saya teruskan ke tim untuk dibalas. Sumber: handoff ke manusia.',
    source: 'human handoff',
    faqId: null,
    conversationId: conversation.id,
  });
}

export interface HandoffResult {
  conversation: ConversationRow;
  transitioned: boolean;
  alerted: boolean;
}

export async function requestHandoff(
  sqlite: Database.Database,
  input: {
    conversationId: string;
    question: string;
    actorUserId: string;
    notifications: NotificationPort;
    assignedUserId?: string | null;
  },
  now = new Date(),
): Promise<PortResult<HandoffResult>> {
  const conversation = conversationById(sqlite, input.conversationId);
  if (!conversation) return { ok: false, reason: 'conflict', message: 'conversation not found' };
  if (conversation.status === 'needs_human') {
    return ok({ conversation, transitioned: false, alerted: false });
  }
  if (conversation.status === 'resolved') {
    return { ok: false, reason: 'conflict', message: 'conversation is resolved; reopen it first' };
  }

  const transition = setConversationStatus(
    sqlite,
    {
      conversationId: conversation.id,
      status: 'needs_human',
      actorUserId: input.actorUserId,
      assignedUserId: input.assignedUserId ?? null,
    },
    now,
  );
  if (!transition.ok) return transition;

  const title = 'Percakapan butuh manusia';
  const body = `Pertanyaan: ${input.question.trim().slice(0, 200)}`;
  const ts = now.toISOString();
  let alerted = false;
  try {
    const result = withTx(sqlite, (tx) => {
      const sent = input.notifications.alert(
        { condition: 'handoff', conditionKey: conversation.id, title, body },
        tx,
      );
      if (sent.ok && sent.data.sent) {
        alerted = true;
        enqueueOutbox(
          tx,
          makeEnvelope({
            event: 'chatbot.handoff.requested',
            data: { conversationId: conversation.id, partyId: conversation.party_id, channel: 'whatsapp' },
            moduleId: 'chatbot',
            actorUserId: input.actorUserId,
            eventId: randomUUID(),
            occurredAt: ts,
          }),
          'bus',
          now,
        );
        appendAudit(
          tx,
          {
            moduleId: 'chatbot',
            actorUserId: input.actorUserId,
            action: 'chatbot.handoff.requested',
            entityType: 'conversation',
            entityId: conversation.id,
            metadata: { question: input.question.trim().slice(0, 200) },
          },
          now,
        );
      }
      return sent;
    });
    if (!result.ok) return result as PortResult<never>;
  } catch (error) {
    return { ok: false, reason: 'conflict', message: error instanceof Error ? error.message : 'handoff failed' };
  }

  return ok({
    conversation: (conversationById(sqlite, conversation.id) as ConversationRow) ?? conversation,
    transitioned: true,
    alerted,
  });
}

export interface InboxCounts {
  open: number;
  needsHuman: number;
  resolvedToday: number;
  handoffRate: number;
}

/** CB-11: header counts only, no analytics screen and no SLA clock. */
export function inboxCounts(sqlite: Database.Database, now = new Date()): InboxCounts {
  const day = now.toISOString().slice(0, 10);
  const open = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status <> 'resolved'").get() as { n: number }
  ).n;
  const needsHuman = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status = 'needs_human'").get() as { n: number }
  ).n;
  const resolvedToday = (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status = 'resolved' AND substr(updated_at, 1, 10) = ?")
      .get(day) as { n: number }
  ).n;
  const total = (sqlite.prepare('SELECT COUNT(*) AS n FROM bot_conversations').get() as { n: number }).n;
  const handoffRate = total === 0 ? 0 : Math.round((needsHuman / total) * 100);
  return { open, needsHuman, resolvedToday, handoffRate };
}
