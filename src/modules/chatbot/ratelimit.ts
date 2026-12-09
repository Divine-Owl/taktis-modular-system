import type Database from 'better-sqlite3';
import { ok, type PortResult } from '../../core/ports/result';

/** Eight messages per minute, with a burst of eight. */
export const CAPACITY = 8;
export const REFILL_PER_MS = CAPACITY / 60_000;
/** Three refusals in a row trigger the block. */
export const ABUSE_AFTER = 3;
export const BLOCK_MS = 15 * 60 * 1000;

export interface RateRow {
  conversation_id: string;
  tokens: number;
  violations: number;
  blocked_until: string | null;
  updated_at: string;
}

export interface RateDecision {
  allowed: boolean;
  reason: 'ok' | 'limited' | 'blocked';
  tokens: number;
  violations: number;
  blockedUntil: string | null;
  newlyBlocked: boolean;
}

function readRow(sqlite: Database.Database, conversationId: string): RateRow | null {
  return (
    (sqlite.prepare('SELECT * FROM bot_rate_limits WHERE conversation_id = ?').get(conversationId) as
      | RateRow
      | undefined) ?? null
  );
}

function saveRow(sqlite: Database.Database, row: RateRow): void {
  sqlite
    .prepare(
      `INSERT INTO bot_rate_limits (conversation_id, tokens, violations, blocked_until, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (conversation_id) DO UPDATE SET
         tokens = excluded.tokens,
         violations = excluded.violations,
         blocked_until = excluded.blocked_until,
         updated_at = excluded.updated_at`,
    )
    .run(row.conversation_id, row.tokens, row.violations, row.blocked_until, row.updated_at);
}

/** Lazy refill: elapsed time since the last touch decides the new balance. */
export function refill(tokens: number, updatedAt: string, now: Date): number {
  const elapsed = Math.max(0, now.getTime() - new Date(updatedAt).getTime());
  return Math.min(CAPACITY, tokens + elapsed * REFILL_PER_MS);
}

export function isBlocked(sqlite: Database.Database, conversationId: string, now = new Date()): boolean {
  const row = readRow(sqlite, conversationId);
  if (!row?.blocked_until) return false;
  return now.getTime() < new Date(row.blocked_until).getTime();
}

export function rateState(sqlite: Database.Database, conversationId: string, now = new Date()): RateRow {
  const row = readRow(sqlite, conversationId);
  if (!row) {
    return { conversation_id: conversationId, tokens: CAPACITY, violations: 0, blocked_until: null, updated_at: now.toISOString() };
  }
  const tokens = refill(row.tokens, row.updated_at, now);
  return { ...row, tokens };
}

/**
 * CB-12: one token per inbound message. A block survives restart because the
 * row is the state. A third straight refusal blocks for fifteen minutes and is
 * logged once.
 */
export function consumeToken(
  sqlite: Database.Database,
  conversationId: string,
  now = new Date(),
): PortResult<RateDecision> {
  if (conversationId.trim() === '') return { ok: false, reason: 'conflict', message: 'conversation id is required' };
  const exists = sqlite.prepare('SELECT 1 FROM bot_conversations WHERE id = ?').get(conversationId);
  if (!exists) return { ok: false, reason: 'conflict', message: 'conversation not found' };

  const current = rateState(sqlite, conversationId, now);
  const ts = now.toISOString();

  if (current.blocked_until && now.getTime() < new Date(current.blocked_until).getTime()) {
    return ok({
      allowed: false,
      reason: 'blocked',
      tokens: current.tokens,
      violations: current.violations,
      blockedUntil: current.blocked_until,
      newlyBlocked: false,
    });
  }

  // An expired block starts clean instead of carrying the old refusal count.
  const violations = current.blocked_until ? 0 : current.violations;

  if (current.tokens < 1) {
    const nextViolations = violations + 1;
    const newlyBlocked = nextViolations >= ABUSE_AFTER;
    const blockedUntil = newlyBlocked ? new Date(now.getTime() + BLOCK_MS).toISOString() : null;
    saveRow(sqlite, {
      conversation_id: conversationId,
      tokens: current.tokens,
      violations: nextViolations,
      blocked_until: blockedUntil,
      updated_at: ts,
    });
    if (newlyBlocked) {
      console.warn(
        `[chatbot] conversation ${conversationId} blocked until ${blockedUntil} after repeated rate limit abuse`,
      );
    }
    return ok({
      allowed: false,
      reason: newlyBlocked ? 'blocked' : 'limited',
      tokens: current.tokens,
      violations: nextViolations,
      blockedUntil,
      newlyBlocked,
    });
  }

  const tokens = current.tokens - 1;
  saveRow(sqlite, {
    conversation_id: conversationId,
    tokens,
    violations: 0,
    blocked_until: null,
    updated_at: ts,
  });
  return ok({ allowed: true, reason: 'ok', tokens, violations: 0, blockedUntil: null, newlyBlocked: false });
}

export function clearLimit(sqlite: Database.Database, conversationId: string): void {
  sqlite.prepare('DELETE FROM bot_rate_limits WHERE conversation_id = ?').run(conversationId);
}
