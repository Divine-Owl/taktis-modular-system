import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { makeEnvelope } from '../../core/events/bus';
import { enqueueOutbox } from '../../core/outbox/outbox';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { profileByParty } from './profiles';
import { STAGES, type ProfileView, type Stage, type StageMoveRow } from './schema';

function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

export function stageHistory(sqlite: Database.Database, partyId: string): StageMoveRow[] {
  return sqlite
    .prepare('SELECT * FROM crm_stage_moves WHERE party_id = ? ORDER BY created_at DESC, id DESC')
    .all(partyId) as StageMoveRow[];
}

/**
 * CM-04: the stages are fixed and every move is manual, with a reason. The move
 * writes history and one crm.stage.changed event in the same transaction.
 */
export function moveStage(
  sqlite: Database.Database,
  input: { partyId: string; to: Stage | string; reason: string; actorUserId: string },
  now = new Date(),
): PortResult<{ profile: ProfileView; from: Stage; to: Stage }> {
  if (!isStage(input.to)) return fail('conflict', `unknown stage: ${input.to}`);
  const to: Stage = input.to;
  if (input.reason.trim() === '') return fail('conflict', 'a stage move needs a reason');
  const profile = profileByParty(sqlite, input.partyId);
  if (!profile) return fail('conflict', 'profile not found');
  if (profile.stage === to) return fail('conflict', `profile is already ${to}`);

  const from = profile.stage;
  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare('UPDATE crm_profiles SET stage = ?, updated_at = ? WHERE party_id = ?').run(to, ts, input.partyId);
    tx.sqlite
      .prepare(
        `INSERT INTO crm_stage_moves (id, profile_id, party_id, from_stage, to_stage, reason, actor_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), profile.id, input.partyId, from, to, input.reason.trim(), input.actorUserId, ts);
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.stage.changed',
        entityType: 'profile',
        entityId: profile.id,
        metadata: { partyId: input.partyId, from, to, reason: input.reason.trim() },
      },
      now,
    );
    enqueueOutbox(
      tx,
      makeEnvelope({
        event: 'crm.stage.changed',
        data: { partyId: input.partyId, fromStage: from, toStage: to },
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        eventId: randomUUID(),
        occurredAt: ts,
      }),
      'bus',
      now,
    );
    const updated = profileByParty(tx.sqlite, input.partyId);
    if (!updated) return fail('conflict', 'profile was not stored');
    return ok({ profile: updated, from, to });
  });
}
