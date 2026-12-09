import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { FaqRow } from './schema';

export const FUZZY_THRESHOLD = 0.6;

const SLANG: Record<string, string> = {
  gak: 'tidak',
  ga: 'tidak',
  gk: 'tidak',
  nggak: 'tidak',
  ngga: 'tidak',
  tdk: 'tidak',
  yg: 'yang',
  blm: 'belum',
  udh: 'sudah',
  udah: 'sudah',
  brp: 'berapa',
  hrg: 'harga',
  bgt: 'banget',
  dgn: 'dengan',
  utk: 'untuk',
  klo: 'kalau',
  gmn: 'bagaimana',
  gimana: 'bagaimana',
};

const STOPWORDS = new Set(['apa', 'itu', 'yang', 'di', 'ke', 'mau', 'saya', 'aku', 'ya', 'kah', 'dong', 'sih']);

/** CB-04: lowercase, strip punctuation, expand a small slang dictionary, then tokenize. */
export function normalizeQuestion(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((word) => word !== '')
    .map((word) => SLANG[word] ?? word)
    .filter((word) => !STOPWORDS.has(word))
    .join(' ')
    .trim();
}

export function tokensOf(raw: string): string[] {
  return normalizeQuestion(raw)
    .split(' ')
    .filter((word) => word !== '' && !STOPWORDS.has(word));
}

/** Token overlap as intersection over the geometric mean of both sizes. */
export function overlapScore(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const rightSet = new Set(right);
  const shared = left.filter((token) => rightSet.has(token)).length;
  return shared / Math.sqrt(left.length * right.length);
}

export function faqById(sqlite: Database.Database, id: string): FaqRow | null {
  return (sqlite.prepare('SELECT * FROM bot_faqs WHERE id = ?').get(id) as FaqRow | undefined) ?? null;
}

export function listFaqs(sqlite: Database.Database, filter: { activeOnly?: boolean } = {}): FaqRow[] {
  return sqlite
    .prepare(`SELECT * FROM bot_faqs ${filter.activeOnly ? 'WHERE active = 1' : ''} ORDER BY updated_at DESC, id`)
    .all() as FaqRow[];
}

export function faqVariants(sqlite: Database.Database, faqId: string): string[] {
  return (
    sqlite.prepare('SELECT pattern FROM bot_faq_variants WHERE faq_id = ? ORDER BY pattern').all(faqId) as Array<{
      pattern: string;
    }>
  ).map((row) => row.pattern);
}

function parseTags(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .split(',')
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== '')
    .sort()
    .join(',');
}

export interface FaqInput {
  questionPattern: string;
  answerText: string;
  variants?: string[];
  tags?: string;
  active?: boolean;
  actorUserId: string;
}

export function createFaq(
  sqlite: Database.Database,
  input: FaqInput,
  now = new Date(),
): PortResult<{ faq: FaqRow; variants: string[] }> {
  if (input.questionPattern.trim() === '') return fail('conflict', 'question pattern is required');
  if (input.answerText.trim() === '') return fail('conflict', 'answer is required');

  const id = randomUUID();
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO bot_faqs (id, question_pattern, answer_text, tags, active, hit_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        id,
        input.questionPattern.trim(),
        input.answerText.trim(),
        parseTags(input.tags),
        input.active === false ? 0 : 1,
        ts,
        ts,
      );
    insertVariants(tx.sqlite, id, input.variants ?? [], ts);
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.faq.created',
        entityType: 'faq',
        entityId: id,
        metadata: { pattern: input.questionPattern.trim() },
      },
      now,
    );
    return ok({ faq: faqById(tx.sqlite, id) as FaqRow, variants: faqVariants(tx.sqlite, id) });
  });
}

function insertVariants(sqlite: Database.Database, faqId: string, variants: string[], createdAt: string): void {
  const seen = new Set<string>();
  for (const variant of variants) {
    const pattern = variant.trim();
    if (pattern === '' || seen.has(pattern)) continue;
    seen.add(pattern);
    sqlite
      .prepare('INSERT INTO bot_faq_variants (id, faq_id, pattern, created_at) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), faqId, pattern, createdAt);
  }
}

export interface FaqPatch {
  questionPattern?: string;
  answerText?: string;
  variants?: string[];
  tags?: string;
  active?: boolean;
  reason: string;
}

export function updateFaq(
  sqlite: Database.Database,
  input: { faqId: string; actorUserId: string } & FaqPatch,
  now = new Date(),
): PortResult<{ faq: FaqRow; variants: string[] }> {
  const current = faqById(sqlite, input.faqId);
  if (!current) return fail('conflict', 'faq not found');
  if (input.reason.trim() === '') return fail('conflict', 'a FAQ change needs a reason');
  if (input.questionPattern !== undefined && input.questionPattern.trim() === '') {
    return fail('conflict', 'question pattern cannot be empty');
  }
  if (input.answerText !== undefined && input.answerText.trim() === '') {
    return fail('conflict', 'answer cannot be empty');
  }

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const columns: string[] = ['updated_at = ?'];
    const values: Array<string | number> = [ts];
    const assign = (column: string, value: string | number): void => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (input.questionPattern !== undefined) assign('question_pattern', input.questionPattern.trim());
    if (input.answerText !== undefined) assign('answer_text', input.answerText.trim());
    if (input.tags !== undefined) assign('tags', parseTags(input.tags));
    if (input.active !== undefined) assign('active', input.active ? 1 : 0);
    tx.sqlite.prepare(`UPDATE bot_faqs SET ${columns.join(', ')} WHERE id = ?`).run(...values, current.id);
    if (input.variants !== undefined) {
      tx.sqlite.prepare('DELETE FROM bot_faq_variants WHERE faq_id = ?').run(current.id);
      insertVariants(tx.sqlite, current.id, input.variants, ts);
    }
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.faq.updated',
        entityType: 'faq',
        entityId: current.id,
        metadata: { reason: input.reason.trim() },
      },
      now,
    );
    return ok({ faq: faqById(tx.sqlite, current.id) as FaqRow, variants: faqVariants(tx.sqlite, current.id) });
  });
}

export interface FaqMatch {
  faq: FaqRow;
  score: number;
  matchedPattern: string;
  exact: boolean;
}

/**
 * CB-04: an exact pattern or variant wins outright. Otherwise token overlap
 * above the threshold wins. Inactive FAQs never match.
 */
export function matchFaq(sqlite: Database.Database, question: string): FaqMatch | null {
  const normalized = normalizeQuestion(question);
  if (normalized === '') return null;
  const questionTokens = tokensOf(question);

  let best: FaqMatch | null = null;
  for (const faq of listFaqs(sqlite, { activeOnly: true })) {
    const candidates = [faq.question_pattern, ...faqVariants(sqlite, faq.id)];
    for (const candidate of candidates) {
      if (normalizeQuestion(candidate) === normalized) {
        return { faq, score: 1, matchedPattern: candidate, exact: true };
      }
      const score = overlapScore(questionTokens, tokensOf(candidate));
      if (score >= FUZZY_THRESHOLD && (best === null || score > best.score)) {
        best = { faq, score, matchedPattern: candidate, exact: false };
      }
    }
  }
  return best;
}

export interface FaqTestResult {
  matched: boolean;
  answer: string | null;
  faqId: string | null;
  score: number;
  matchedPattern: string | null;
  exact: boolean;
}

/** Admin test: same matcher, no hit counter, no send. */
export function testFaq(sqlite: Database.Database, question: string): FaqTestResult {
  const match = matchFaq(sqlite, question);
  if (!match) {
    return { matched: false, answer: null, faqId: null, score: 0, matchedPattern: null, exact: false };
  }
  return {
    matched: true,
    answer: match.faq.answer_text,
    faqId: match.faq.id,
    score: match.score,
    matchedPattern: match.matchedPattern,
    exact: match.exact,
  };
}

export function recordFaqHit(sqlite: Database.Database, faqId: string): void {
  sqlite.prepare('UPDATE bot_faqs SET hit_count = hit_count + 1, updated_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    faqId,
  );
}
