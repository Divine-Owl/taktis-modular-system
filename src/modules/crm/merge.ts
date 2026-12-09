import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { normalizePhone } from '../../core/parties/phone';
import type { PartyMergePort } from '../../core/ports/party-merge';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { MergeCandidateRow } from './schema';

interface PartyRow {
  id: string;
  name: string;
  phone: string | null;
  merged_into_id: string | null;
}

export interface DuplicatePair {
  partyId: string;
  otherPartyId: string;
  name: string;
  otherName: string;
  normalizedPhone: string;
}

function partyById(sqlite: Database.Database, partyId: string): PartyRow | null {
  return (sqlite.prepare('SELECT * FROM core_parties WHERE id = ?').get(partyId) as PartyRow | undefined) ?? null;
}

/**
 * CM-03: the same normalized phone on two live parties is the only duplicate
 * signal. CRM shows both records; it never edits them.
 */
export function duplicatePhoneCandidates(sqlite: Database.Database, partyId: string): DuplicatePair[] {
  const party = partyById(sqlite, partyId);
  if (!party || !party.phone || party.merged_into_id) return [];
  const rows = sqlite
    .prepare(
      `SELECT id, name, phone FROM core_parties
       WHERE phone = ? AND id <> ? AND merged_into_id IS NULL
       ORDER BY name, id`,
    )
    .all(party.phone, party.id) as Array<{ id: string; name: string; phone: string }>;
  return rows.map((row) => ({
    partyId: party.id,
    otherPartyId: row.id,
    name: party.name,
    otherName: row.name,
    normalizedPhone: row.phone,
  }));
}

export function mergeCandidateById(sqlite: Database.Database, id: string): MergeCandidateRow | null {
  return (sqlite.prepare('SELECT * FROM crm_merge_candidates WHERE id = ?').get(id) as MergeCandidateRow | undefined) ?? null;
}

export function pendingCandidates(sqlite: Database.Database, limit = 100): MergeCandidateRow[] {
  return sqlite
    .prepare("SELECT * FROM crm_merge_candidates WHERE status = 'pending' ORDER BY created_at, id LIMIT ?")
    .all(limit) as MergeCandidateRow[];
}

/**
 * CM-03: CRM writes a request row. Core executes the merge; this module never
 * rewrites another module's rows.
 */
export function requestMerge(
  sqlite: Database.Database,
  input: { partyAId: string; partyBId: string; actorUserId: string },
  now = new Date(),
): PortResult<{ candidate: MergeCandidateRow; created: boolean }> {
  if (input.partyAId === input.partyBId) return fail('conflict', 'a party cannot merge into itself');
  const a = partyById(sqlite, input.partyAId);
  const b = partyById(sqlite, input.partyBId);
  if (!a || !b) return fail('conflict', 'party not found');
  if (a.merged_into_id || b.merged_into_id) return fail('conflict', 'a party is already merged');
  if (!a.phone || !b.phone || a.phone !== b.phone) {
    return fail('conflict', 'the parties do not share a normalized phone');
  }

  const existing = sqlite
    .prepare(
      `SELECT * FROM crm_merge_candidates
       WHERE status = 'pending'
         AND ((party_a_id = ? AND party_b_id = ?) OR (party_a_id = ? AND party_b_id = ?))
       LIMIT 1`,
    )
    .get(input.partyAId, input.partyBId, input.partyBId, input.partyAId) as MergeCandidateRow | undefined;
  if (existing) return ok({ candidate: existing, created: false });

  const ts = now.toISOString();
  const id = randomUUID();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO crm_merge_candidates (id, party_a_id, party_b_id, normalized_phone, status, requested_by, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, input.partyAId, input.partyBId, a.phone as string, input.actorUserId, ts);
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.merge.requested',
        entityType: 'merge_candidate',
        entityId: id,
        metadata: { partyAId: input.partyAId, partyBId: input.partyBId },
      },
      now,
    );
    const candidate = mergeCandidateById(tx.sqlite, id);
    if (!candidate) return fail('conflict', 'merge candidate was not stored');
    return ok({ candidate, created: true });
  });
}

/**
 * CM-03: Core calls this inside its merge transaction. Only crm_* rows move.
 * When both parties already have a profile, the losing profile's stage moves
 * join the winner and the losing profile row is removed.
 */
export const crmPartyMergePort: PartyMergePort = {
  repoint(fromPartyId, toPartyId, tx) {
    const ts = new Date().toISOString();
    let changes = 0;

    const fromProfile = tx.sqlite
      .prepare('SELECT id FROM crm_profiles WHERE party_id = ?')
      .get(fromPartyId) as { id: string } | undefined;
    const toProfile = tx.sqlite
      .prepare('SELECT id FROM crm_profiles WHERE party_id = ?')
      .get(toPartyId) as { id: string } | undefined;

    if (fromProfile && toProfile) {
      changes += tx.sqlite
        .prepare('UPDATE crm_stage_moves SET profile_id = ? WHERE profile_id = ?')
        .run(toProfile.id, fromProfile.id).changes;
      changes += tx.sqlite.prepare('DELETE FROM crm_profiles WHERE id = ?').run(fromProfile.id).changes;
    } else if (fromProfile) {
      changes += tx.sqlite
        .prepare('UPDATE crm_profiles SET party_id = ?, updated_at = ? WHERE id = ?')
        .run(toPartyId, ts, fromProfile.id).changes;
    }

    changes += tx.sqlite.prepare('UPDATE crm_stage_moves SET party_id = ? WHERE party_id = ?').run(toPartyId, fromPartyId).changes;
    changes += tx.sqlite.prepare('UPDATE crm_interactions SET party_id = ? WHERE party_id = ?').run(toPartyId, fromPartyId).changes;
    changes += tx.sqlite.prepare('UPDATE crm_tasks SET party_id = ? WHERE party_id = ?').run(toPartyId, fromPartyId).changes;

    const candidates = tx.sqlite
      .prepare('SELECT id, party_a_id, party_b_id FROM crm_merge_candidates WHERE party_a_id = ? OR party_b_id = ?')
      .all(fromPartyId, fromPartyId) as Array<{ id: string; party_a_id: string; party_b_id: string }>;
    for (const candidate of candidates) {
      const partyA = candidate.party_a_id === fromPartyId ? toPartyId : candidate.party_a_id;
      const partyB = candidate.party_b_id === fromPartyId ? toPartyId : candidate.party_b_id;
      if (partyA === partyB) {
        changes += tx.sqlite.prepare('DELETE FROM crm_merge_candidates WHERE id = ?').run(candidate.id).changes;
      } else {
        changes += tx.sqlite
          .prepare(
            "UPDATE crm_merge_candidates SET party_a_id = ?, party_b_id = ?, status = 'merged', resolved_at = ? WHERE id = ?",
          )
          .run(partyA, partyB, ts, candidate.id).changes;
      }
    }

    return changes;
  },
};

/** Normalizes a raw phone for display and detection. */
export function normalizedPhone(raw: string): string | null {
  const result = normalizePhone(raw);
  return result.ok ? result.value : null;
}
