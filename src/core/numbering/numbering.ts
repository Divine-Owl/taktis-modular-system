import { z } from 'zod';
import type { Tx } from '../ports/tx';
import { ok, type PortResult } from '../ports/result';

const inputSchema = z.object({
  documentType: z.string().min(1).max(32),
  scope: z.string().max(32).default(''),
  prefix: z.string().max(16).optional(),
  pad: z.number().int().min(1).max(12).default(4),
});

export interface NumberAllocation {
  value: string;
  sequence: number;
}

/**
 * Allocates the next document number inside the caller's transaction. The row
 * is inserted on first use and incremented with one UPDATE ... RETURNING, so
 * two connections cannot read the same sequence and a rollback returns the
 * number to the pool.
 */
export function nextDocumentNumber(tx: Tx, input: z.input<typeof inputSchema>): PortResult<NumberAllocation> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'conflict', message: 'invalid numbering input' };
  const { documentType, scope, prefix, pad } = parsed.data;

  tx.sqlite
    .prepare('INSERT OR IGNORE INTO core_sequences (document_type, scope, prefix, next_value) VALUES (?, ?, ?, 1)')
    .run(documentType, scope, prefix ?? '');

  if (prefix !== undefined) {
    tx.sqlite.prepare('UPDATE core_sequences SET prefix = ? WHERE document_type = ? AND scope = ?').run(prefix, documentType, scope);
  }

  const row = tx.sqlite
    .prepare(
      'UPDATE core_sequences SET next_value = next_value + 1 WHERE document_type = ? AND scope = ? RETURNING next_value, prefix',
    )
    .get(documentType, scope) as { next_value: number; prefix: string } | undefined;

  if (!row) return { ok: false, reason: 'unavailable', message: 'sequence row missing' };
  const sequence = row.next_value - 1;
  return ok({ value: `${row.prefix}${String(sequence).padStart(pad, '0')}`, sequence });
}
