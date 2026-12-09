import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { CHANNELS, type Channel, type Direction, type InteractionRow } from './schema';

export interface InteractionInput {
  partyId: string;
  channel: Channel | string;
  direction: Direction | string;
  summary: string;
  sourceModule: string;
  sourceId: string;
  actorUserId: string;
  occurredAt?: string;
}

function validate(input: InteractionInput): string | null {
  if (!CHANNELS.includes(input.channel as Channel)) return `unknown channel: ${input.channel}`;
  if (input.direction !== 'inbound' && input.direction !== 'outbound') return `unknown direction: ${input.direction}`;
  if (input.summary.trim() === '') return 'summary is required';
  if (input.sourceModule.trim() === '') return 'source module is required';
  if (input.sourceId.trim() === '') return 'source id is required';
  if (input.occurredAt && Number.isNaN(new Date(input.occurredAt).getTime())) return 'occurred time is invalid';
  return null;
}

export function interactionById(sqlite: Database.Database, id: string): InteractionRow | null {
  return (sqlite.prepare('SELECT * FROM crm_interactions WHERE id = ?').get(id) as InteractionRow | undefined) ?? null;
}

export function interactionBySource(
  sqlite: Database.Database,
  sourceModule: string,
  sourceId: string,
): InteractionRow | null {
  return (
    (sqlite
      .prepare('SELECT * FROM crm_interactions WHERE source_module = ? AND source_id = ?')
      .get(sourceModule, sourceId) as InteractionRow | undefined) ?? null
  );
}

/** CM-02: the same source record can only create one interaction. */
export function logInteraction(
  sqlite: Database.Database,
  input: InteractionInput,
  now = new Date(),
): PortResult<{ interaction: InteractionRow; created: boolean }> {
  const problem = validate(input);
  if (problem) return fail('conflict', problem);
  const party = sqlite.prepare('SELECT id FROM core_parties WHERE id = ?').get(input.partyId) as
    | { id: string }
    | undefined;
  if (!party) return fail('conflict', `unknown party: ${input.partyId}`);

  const existing = interactionBySource(sqlite, input.sourceModule, input.sourceId);
  if (existing) return ok({ interaction: existing, created: false });

  const ts = now.toISOString();
  const occurredAt = input.occurredAt ? new Date(input.occurredAt).toISOString() : ts;
  const id = randomUUID();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO crm_interactions
          (id, party_id, channel, direction, summary, source_module, source_id, actor_user_id, occurred_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.partyId,
        input.channel,
        input.direction,
        input.summary.trim(),
        input.sourceModule.trim(),
        input.sourceId.trim(),
        input.actorUserId,
        occurredAt,
        ts,
      );
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.interaction.logged',
        entityType: 'interaction',
        entityId: id,
        metadata: { partyId: input.partyId, channel: input.channel, direction: input.direction },
      },
      now,
    );
    const interaction = interactionById(tx.sqlite, id);
    if (!interaction) return fail('conflict', 'interaction was not stored');
    return ok({ interaction, created: true });
  });
}

/** Newest first for the customer detail list. */
export function partyInteractions(sqlite: Database.Database, partyId: string, limit = 50): InteractionRow[] {
  return sqlite
    .prepare('SELECT * FROM crm_interactions WHERE party_id = ? ORDER BY occurred_at DESC, id DESC LIMIT ?')
    .all(partyId, limit) as InteractionRow[];
}

/** Oldest first, for merging into the timeline. */
export function partyInteractionsAscending(sqlite: Database.Database, partyId: string, limit = 200): InteractionRow[] {
  return sqlite
    .prepare('SELECT * FROM crm_interactions WHERE party_id = ? ORDER BY occurred_at, id LIMIT ?')
    .all(partyId, limit) as InteractionRow[];
}
