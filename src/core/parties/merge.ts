import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { findPartyById } from './parties';
import { listPartyMergePorts } from './merge-registry';
import { withTx } from '../db/tx';

export interface MergeEvent {
  event: 'core.party.merged';
  data: { fromPartyId: string; toPartyId: string; candidatesMerged: number };
}

export interface MergeResult {
  merged: boolean;
  candidatesMerged: number;
}

export interface MergeOptions {
  now?: Date;
  emit?: (event: MergeEvent) => void;
}

/**
 * Merges fromId into toId in one transaction. Every registered module repoints
 * its own rows through PartyMergePort. The losing party keeps its row with
 * merged_into_id set. A second call with the same pair is a no-op.
 */
export function mergeParties(
  sqlite: Database.Database,
  input: { fromId: string; toId: string; actorUserId: string },
  options: MergeOptions = {},
): MergeResult {
  if (input.fromId === input.toId) throw new Error('cannot merge a party into itself');

  const from = findPartyById(sqlite, input.fromId);
  const to = findPartyById(sqlite, input.toId);
  if (!from) throw new Error(`party not found: ${input.fromId}`);
  if (!to) throw new Error(`party not found: ${input.toId}`);
  if (to.merged_into_id !== null) throw new Error(`target party ${input.toId} is already merged`);

  if (from.merged_into_id !== null) {
    if (from.merged_into_id === input.toId) return { merged: false, candidatesMerged: 0 };
    throw new Error(`party ${input.fromId} is already merged into ${from.merged_into_id}`);
  }

  const now = options.now ?? new Date();
  const ports = listPartyMergePorts();

  const candidatesMerged = withTx(sqlite, (tx) => {
    let total = 0;
    for (const entry of ports) {
      total += entry.port.repoint(input.fromId, input.toId, tx);
    }
    tx.sqlite
      .prepare('UPDATE core_parties SET merged_into_id = ?, updated_at = ? WHERE id = ?')
      .run(input.toId, now.toISOString(), input.fromId);
    tx.sqlite
      .prepare(
        `INSERT INTO core_party_merges (id, from_party_id, into_party_id, actor_user_id, candidates_merged, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), input.fromId, input.toId, input.actorUserId, total, now.toISOString());
    return total;
  });

  options.emit?.({
    event: 'core.party.merged',
    data: { fromPartyId: input.fromId, toPartyId: input.toId, candidatesMerged },
  });

  return { merged: true, candidatesMerged };
}
