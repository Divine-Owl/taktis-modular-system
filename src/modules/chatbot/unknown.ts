import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { createFaq, normalizeQuestion } from './faq';
import type { UnknownQuestionRow, UnknownStatus } from './schema';

export function unknownById(sqlite: Database.Database, id: string): UnknownQuestionRow | null {
  return (
    (sqlite.prepare('SELECT * FROM bot_unknown_questions WHERE id = ?').get(id) as UnknownQuestionRow | undefined) ??
    null
  );
}

export function listUnknown(
  sqlite: Database.Database,
  filter: { status?: UnknownStatus; limit?: number } = {},
): UnknownQuestionRow[] {
  return sqlite
    .prepare(
      `SELECT * FROM bot_unknown_questions
       ${filter.status ? 'WHERE status = ?' : ''}
       ORDER BY count DESC, last_seen_at DESC LIMIT ?`,
    )
    .all(...(filter.status ? [filter.status, filter.limit ?? 100] : [filter.limit ?? 100])) as UnknownQuestionRow[];
}

/** CB-08: one row per normalized question, counted, never duplicated. */
export function recordUnknown(
  sqlite: Database.Database,
  input: { question: string; conversationId?: string | null },
  now = new Date(),
): PortResult<{ unknown: UnknownQuestionRow; created: boolean }> {
  const question = input.question.trim();
  if (question === '') return fail('conflict', 'question is required');
  const normalized = normalizeQuestion(question);
  if (normalized === '') return fail('conflict', 'question is empty after normalization');

  const existing = sqlite
    .prepare('SELECT * FROM bot_unknown_questions WHERE normalized = ?')
    .get(normalized) as UnknownQuestionRow | undefined;
  const ts = now.toISOString();
  if (existing) {
    sqlite
      .prepare(
        "UPDATE bot_unknown_questions SET count = count + 1, last_seen_at = ?, status = CASE WHEN status = 'dismissed' THEN 'open' ELSE status END WHERE id = ?",
      )
      .run(ts, existing.id);
    return ok({ unknown: unknownById(sqlite, existing.id) as UnknownQuestionRow, created: false });
  }

  const id = randomUUID();
  sqlite
    .prepare(
      `INSERT INTO bot_unknown_questions
        (id, conversation_id, question, normalized, count, status, faq_id, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, 1, 'open', NULL, ?, ?)`,
    )
    .run(id, input.conversationId ?? null, question, normalized, ts, ts);
  return ok({ unknown: unknownById(sqlite, id) as UnknownQuestionRow, created: true });
}

/** CB-08: one click turns a candidate into an active FAQ. */
export function convertUnknownToFaq(
  sqlite: Database.Database,
  input: {
    unknownId: string;
    questionPattern?: string;
    answerText: string;
    variants?: string[];
    actorUserId: string;
  },
  now = new Date(),
): PortResult<{ faqId: string; unknown: UnknownQuestionRow }> {
  const candidate = unknownById(sqlite, input.unknownId);
  if (!candidate) return fail('conflict', 'unknown question not found');
  if (candidate.status === 'converted') return fail('conflict', 'candidate is already converted');

  return withTx(sqlite, (tx) => {
    const created = createFaq(
      tx.sqlite,
      {
        questionPattern: input.questionPattern ?? candidate.question,
        answerText: input.answerText,
        variants: input.variants,
        actorUserId: input.actorUserId,
      },
      now,
    );
    if (!created.ok) return created as PortResult<never>;
    tx.sqlite
      .prepare("UPDATE bot_unknown_questions SET status = 'converted', faq_id = ?, last_seen_at = ? WHERE id = ?")
      .run(created.data.faq.id, now.toISOString(), candidate.id);
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.unknown.converted',
        entityType: 'unknown_question',
        entityId: candidate.id,
        metadata: { faqId: created.data.faq.id },
      },
      now,
    );
    return ok({ faqId: created.data.faq.id, unknown: unknownById(tx.sqlite, candidate.id) as UnknownQuestionRow });
  });
}

export function dismissUnknown(
  sqlite: Database.Database,
  input: { unknownId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ unknown: UnknownQuestionRow }> {
  const candidate = unknownById(sqlite, input.unknownId);
  if (!candidate) return fail('conflict', 'unknown question not found');
  if (candidate.status !== 'open') return fail('conflict', `candidate is ${candidate.status}`);
  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare("UPDATE bot_unknown_questions SET status = 'dismissed' WHERE id = ?").run(candidate.id);
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.unknown.dismissed',
        entityType: 'unknown_question',
        entityId: candidate.id,
        metadata: {},
      },
      now,
    );
    return ok({ unknown: unknownById(tx.sqlite, candidate.id) as UnknownQuestionRow });
  });
}
