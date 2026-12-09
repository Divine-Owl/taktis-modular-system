import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { aiConfigFromEnv, type AiConfig } from '../../core/ai/ai';
import { hasAddon } from '../../core/license/license';
import type { AiPort } from '../../core/ports/ai';
import type { NotificationPort } from '../../core/ports/notification';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { answerQuestion, type AnswerPorts } from './answers';
import { conversationById } from './channel';
import { listFaqs, matchFaq, recordFaqHit } from './faq';
import { requestHandoff, resolveInbound } from './handoff';
import type { ConversationRow } from './schema';
import { recordUnknown } from './unknown';

export const LLM_ADDON = 'CB-09';
/** Below this the model answer is discarded and the thread goes to a human. */
export const CONFIDENCE_THRESHOLD = 0.6;
const FAQ_CONTEXT_LIMIT = 5;

export interface LlmDeps {
  ai: AiPort;
  notifications: NotificationPort;
  enabled: boolean;
}

export interface LlmInput {
  conversationId: string;
  question: string;
  actorUserId: string;
}

export interface LlmResult {
  status: 'faq' | 'answer' | 'llm' | 'handoff';
  answer: string;
  source: string;
  faqId: string | null;
  confidence: number;
  conversationId: string;
}

export function llmAvailable(addonLicensed: boolean, config: AiConfig = aiConfigFromEnv()): boolean {
  return addonLicensed && config.enabled;
}

interface ParsedAnswer {
  answer: string;
  confidence: number;
}

/** The model replies with JSON. A fenced block or stray prose still parses. */
export function parseLlmAnswer(text: string): ParsedAnswer | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    const answer = typeof parsed.answer === 'string' ? parsed.answer.trim() : '';
    const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : Number.NaN;
    if (answer === '' || !Number.isFinite(confidence)) return null;
    return { answer, confidence: Math.max(0, Math.min(1, confidence)) };
  } catch {
    return null;
  }
}

function contextFor(sqlite: Database.Database): string[] {
  return listFaqs(sqlite, { activeOnly: true })
    .slice(0, FAQ_CONTEXT_LIMIT)
    .map((faq) => `T: ${faq.question_pattern}\nJ: ${faq.answer_text}`);
}

function promptFor(question: string, context: string[]): string {
  return [
    'Jawab pertanyaan pelanggan hanya memakai konteks yang diberikan.',
    'Jangan mengarang data pesanan, stok, harga, atau status pengiriman.',
    'Jika konteks tidak cukup, turunkan keyakinan.',
    'Balas hanya JSON: {"answer":"...","confidence":0.0}',
    `Pertanyaan: ${question.trim()}`,
    context.length > 0 ? `Konteks:\n${context.join('\n\n')}` : 'Konteks: (kosong)',
  ].join('\n');
}

function logRun(
  sqlite: Database.Database,
  input: { conversationId: string; question: string; mode: 'answer' | 'handoff'; confidence: number; source: string },
  now: Date,
): void {
  sqlite
    .prepare(
      'INSERT INTO bot_llm_runs (id, conversation_id, question, mode, confidence, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      randomUUID(),
      input.conversationId,
      input.question.trim().slice(0, 500),
      input.mode,
      input.confidence,
      input.source,
      now.toISOString(),
    );
}

async function handoff(
  sqlite: Database.Database,
  input: LlmInput,
  conversation: ConversationRow,
  notifications: NotificationPort,
  now: Date,
): Promise<PortResult<LlmResult>> {
  recordUnknown(sqlite, { question: input.question, conversationId: conversation.id }, now);
  const requested = await requestHandoff(
    sqlite,
    {
      conversationId: conversation.id,
      question: input.question,
      actorUserId: input.actorUserId,
      notifications,
    },
    now,
  );
  if (!requested.ok) return requested as PortResult<never>;
  return ok({
    status: 'handoff',
    answer:
      'Pertanyaan ini belum bisa dijawab otomatis. Saya teruskan ke tim untuk dibalas. Sumber: handoff ke manusia.',
    source: 'human handoff',
    faqId: null,
    confidence: 0,
    conversationId: conversation.id,
  });
}

/**
 * CB-09: FAQ and business data answer first through the existing rules. Only an
 * unmatched question reaches the model, with FAQ context and no table access.
 * A low-confidence answer is discarded and the thread falls back to handoff.
 * Without the add-on, or with the gateway off, this is exactly resolveInbound.
 */
export async function resolveWithLlm(
  sqlite: Database.Database,
  deps: LlmDeps,
  input: LlmInput,
  answerPorts: AnswerPorts,
  now = new Date(),
): Promise<PortResult<LlmResult>> {
  const conversation = conversationById(sqlite, input.conversationId);
  if (!conversation) return fail('conflict', 'conversation not found');

  if (!hasAddon(LLM_ADDON) || !deps.enabled) {
    const rules = await resolveInbound(
      sqlite,
      {
        conversationId: input.conversationId,
        question: input.question,
        actorUserId: input.actorUserId,
        notifications: deps.notifications,
      },
      answerPorts,
      now,
    );
    if (!rules.ok) return rules as PortResult<never>;
    return ok({
      status: rules.data.status,
      answer: rules.data.answer,
      source: rules.data.source,
      faqId: rules.data.faqId,
      confidence: rules.data.status === 'handoff' ? 0 : 1,
      conversationId: rules.data.conversationId,
    });
  }

  const faq = matchFaq(sqlite, input.question);
  if (faq) {
    recordFaqHit(sqlite, faq.faq.id);
    return ok({
      status: 'faq',
      answer: faq.faq.answer_text,
      source: `FAQ ${faq.faq.id}`,
      faqId: faq.faq.id,
      confidence: 1,
      conversationId: conversation.id,
    });
  }

  const data = await answerQuestion(sqlite, input.question, { partyId: conversation.party_id }, answerPorts);
  if (!data.ok) return data as PortResult<never>;
  if (data.data.kind !== 'unknown') {
    return ok({
      status: 'answer',
      answer: data.data.answer,
      source: data.data.source,
      faqId: null,
      confidence: 1,
      conversationId: conversation.id,
    });
  }

  const completion = await deps.ai.complete({
    moduleId: 'chatbot',
    prompt: promptFor(input.question, contextFor(sqlite)),
    maxTokens: 300,
  });
  if (!completion.ok) {
    const rules = await resolveInbound(
      sqlite,
      {
        conversationId: input.conversationId,
        question: input.question,
        actorUserId: input.actorUserId,
        notifications: deps.notifications,
      },
      answerPorts,
      now,
    );
    if (!rules.ok) return rules as PortResult<never>;
    return ok({
      status: rules.data.status,
      answer: rules.data.answer,
      source: rules.data.source,
      faqId: rules.data.faqId,
      confidence: 0,
      conversationId: rules.data.conversationId,
    });
  }

  const parsed = parseLlmAnswer(completion.data.text);
  if (!parsed || parsed.confidence < CONFIDENCE_THRESHOLD) {
    const result = await handoff(sqlite, input, conversation, deps.notifications, now);
    if (result.ok) {
      logRun(
        sqlite,
        {
          conversationId: conversation.id,
          question: input.question,
          mode: 'handoff',
          confidence: parsed?.confidence ?? 0,
          source: 'llm:low_confidence',
        },
        now,
      );
    }
    return result;
  }

  logRun(
    sqlite,
    {
      conversationId: conversation.id,
      question: input.question,
      mode: 'answer',
      confidence: parsed.confidence,
      source: 'llm:faq_context',
    },
    now,
  );
  return ok({
    status: 'llm',
    answer: parsed.answer,
    source: 'AI + FAQ context',
    faqId: null,
    confidence: parsed.confidence,
    conversationId: conversation.id,
  });
}

export function llmRunCount(sqlite: Database.Database, conversationId?: string): number {
  const exists = sqlite
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'bot_llm_runs'")
    .get() as { n: number };
  if (exists.n === 0) return 0;
  if (conversationId) {
    return (
      sqlite.prepare('SELECT COUNT(*) AS n FROM bot_llm_runs WHERE conversation_id = ?').get(conversationId) as {
        n: number;
      }
    ).n;
  }
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM bot_llm_runs').get() as { n: number }).n;
}
