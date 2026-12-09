import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { CannedReplyRow } from './schema';

function normalizeShortcut(raw: string): string {
  return raw.trim().replace(/^\//, '').toLowerCase();
}

export function cannedByShortcut(sqlite: Database.Database, shortcut: string): CannedReplyRow | null {
  return (
    (sqlite.prepare('SELECT * FROM bot_canned_replies WHERE shortcut = ?').get(normalizeShortcut(shortcut)) as
      | CannedReplyRow
      | undefined) ?? null
  );
}

export function listCanned(sqlite: Database.Database): CannedReplyRow[] {
  return sqlite.prepare('SELECT * FROM bot_canned_replies ORDER BY shortcut').all() as CannedReplyRow[];
}

/** CB-07: the composer shortcut expands to the stored text. */
export function expandCanned(sqlite: Database.Database, shortcut: string): PortResult<{ shortcut: string; body: string }> {
  const normalized = normalizeShortcut(shortcut);
  if (normalized === '') return fail('conflict', 'shortcut is required');
  const row = cannedByShortcut(sqlite, normalized);
  if (!row) return fail('conflict', `unknown shortcut: ${normalized}`);
  return ok({ shortcut: row.shortcut, body: row.body });
}

export function createCanned(
  sqlite: Database.Database,
  input: { shortcut: string; body: string; tags?: string; actorUserId: string },
  now = new Date(),
): PortResult<{ canned: CannedReplyRow }> {
  const shortcut = normalizeShortcut(input.shortcut);
  if (shortcut === '') return fail('conflict', 'shortcut is required');
  if (!/^[a-z0-9_-]+$/.test(shortcut)) return fail('conflict', 'shortcut must be letters, digits, dash, or underscore');
  if (input.body.trim() === '') return fail('conflict', 'canned reply body is required');
  if (cannedByShortcut(sqlite, shortcut)) return fail('conflict', `shortcut already exists: ${shortcut}`);

  const id = randomUUID();
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO bot_canned_replies (id, shortcut, body, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        shortcut,
        input.body.trim(),
        (input.tags ?? '')
          .split(',')
          .map((tag) => tag.trim().toLowerCase())
          .filter((tag) => tag !== '')
          .sort()
          .join(','),
        ts,
        ts,
      );
    appendAudit(
      tx,
      {
        moduleId: 'chatbot',
        actorUserId: input.actorUserId,
        action: 'chatbot.canned.created',
        entityType: 'canned_reply',
        entityId: id,
        metadata: { shortcut },
      },
      now,
    );
    return ok({ canned: cannedByShortcut(tx.sqlite, shortcut) as CannedReplyRow });
  });
}
