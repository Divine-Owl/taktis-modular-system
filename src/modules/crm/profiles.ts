import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAudit } from '../../core/audit/audit';
import { withTx } from '../../core/db/tx';
import { updateParty } from '../../core/parties/parties';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { STAGES, type ProfileRow, type ProfileView, type Stage } from './schema';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ProfileInput {
  partyId: string;
  stage?: Stage;
  source?: string;
  notes?: string;
  birthday?: string | null;
  tags?: string[];
  actorUserId: string;
}

interface PartyRow {
  id: string;
  type: string;
  name: string;
  phone: string | null;
  email: string | null;
  tags: string;
  do_not_contact: number;
  merged_into_id: string | null;
}

function partyById(sqlite: Database.Database, partyId: string): PartyRow | null {
  return (sqlite.prepare('SELECT * FROM core_parties WHERE id = ?').get(partyId) as PartyRow | undefined) ?? null;
}

function tagsOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

export function profileById(sqlite: Database.Database, profileId: string): ProfileView | null {
  const row = sqlite.prepare('SELECT * FROM crm_profiles WHERE id = ?').get(profileId) as ProfileRow | undefined;
  if (!row) return null;
  const party = partyById(sqlite, row.party_id);
  if (!party) return null;
  return {
    ...row,
    name: party.name,
    phone: party.phone,
    email: party.email,
    tags: tagsOf(party.tags),
    do_not_contact: party.do_not_contact === 1,
  };
}

export function profileByParty(sqlite: Database.Database, partyId: string): ProfileView | null {
  const row = sqlite.prepare('SELECT id FROM crm_profiles WHERE party_id = ?').get(partyId) as { id: string } | undefined;
  return row ? profileById(sqlite, row.id) : null;
}

export function listProfiles(
  sqlite: Database.Database,
  filter: { stage?: Stage; limit?: number } = {},
): ProfileView[] {
  const rows = sqlite
    .prepare(
      `SELECT p.id FROM crm_profiles p
       ${filter.stage ? 'WHERE p.stage = ?' : ''}
       ORDER BY p.updated_at DESC, p.id
       LIMIT ?`,
    )
    .all(...(filter.stage ? [filter.stage, filter.limit ?? 200] : [filter.limit ?? 200])) as Array<{ id: string }>;
  return rows.map((row) => profileById(sqlite, row.id)).filter((view): view is ProfileView => view !== null);
}

function validateStage(stage: string): stage is Stage {
  return (STAGES as readonly string[]).includes(stage);
}

/**
 * CM-01: a profile extends a customer party. The party must exist here and not
 * be merged away. Tags are Core data; passing them writes the party, never a
 * second tag table.
 */
export function ensureProfile(
  sqlite: Database.Database,
  input: ProfileInput,
  now = new Date(),
): PortResult<{ profile: ProfileView; created: boolean }> {
  const party = partyById(sqlite, input.partyId);
  if (!party) return fail('conflict', 'party not found');
  if (party.merged_into_id) return fail('conflict', `party is merged into ${party.merged_into_id}`);
  if (party.type !== 'customer' && party.type !== 'both') {
    return fail('conflict', `party ${party.id} is ${party.type}, not a customer`);
  }
  if (input.stage && !validateStage(input.stage)) return fail('conflict', `unknown stage: ${input.stage}`);
  if (input.birthday && !DATE.test(input.birthday)) return fail('conflict', 'birthday must be YYYY-MM-DD');

  const existing = profileByParty(sqlite, input.partyId);
  if (existing) return ok({ profile: existing, created: false });

  const ts = now.toISOString();
  const id = randomUUID();
  return withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO crm_profiles (id, party_id, stage, source, notes, birthday, last_contact_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        input.partyId,
        input.stage ?? 'lead',
        (input.source ?? '').trim(),
        (input.notes ?? '').trim(),
        input.birthday ?? null,
        ts,
        ts,
      );
    if (input.tags) {
      updateParty(tx.sqlite, input.partyId, { tags: input.tags }, now);
    }
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.profile.created',
        entityType: 'profile',
        entityId: id,
        metadata: { partyId: input.partyId, stage: input.stage ?? 'lead' },
      },
      now,
    );
    const profile = profileByParty(tx.sqlite, input.partyId);
    if (!profile) return fail('conflict', 'profile was not stored');
    return ok({ profile, created: true });
  });
}

export interface ProfilePatch {
  stage?: Stage;
  source?: string;
  notes?: string;
  birthday?: string | null;
  tags?: string[];
}

/** Stage changes go through the pipeline, not this patch. */
export function updateProfile(
  sqlite: Database.Database,
  input: { partyId: string; actorUserId: string } & ProfilePatch,
  now = new Date(),
): PortResult<{ profile: ProfileView }> {
  const current = profileByParty(sqlite, input.partyId);
  if (!current) return fail('conflict', 'profile not found');
  if (input.stage !== undefined) return fail('conflict', 'stage changes go through moveStage');
  if (input.birthday && !DATE.test(input.birthday)) return fail('conflict', 'birthday must be YYYY-MM-DD');

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const columns: string[] = ['updated_at = ?'];
    const values: Array<string | null> = [ts];
    const assign = (column: string, value: string | null): void => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (input.source !== undefined) assign('source', input.source.trim());
    if (input.notes !== undefined) assign('notes', input.notes.trim());
    if (input.birthday !== undefined) assign('birthday', input.birthday);
    tx.sqlite.prepare(`UPDATE crm_profiles SET ${columns.join(', ')} WHERE party_id = ?`).run(...values, input.partyId);
    if (input.tags !== undefined) {
      updateParty(tx.sqlite, input.partyId, { tags: input.tags }, now);
    }
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.profile.updated',
        entityType: 'profile',
        entityId: current.id,
        metadata: { partyId: input.partyId },
      },
      now,
    );
    const profile = profileByParty(tx.sqlite, input.partyId);
    if (!profile) return fail('conflict', 'profile was not stored');
    return ok({ profile });
  });
}

/** CM-11: one flag per party, stored on the Core party. There is no consent matrix. */
export function doNotContact(sqlite: Database.Database, partyId: string): boolean {
  const party = partyById(sqlite, partyId);
  return party?.do_not_contact === 1;
}

export function setDoNotContact(
  sqlite: Database.Database,
  input: { partyId: string; doNotContact: boolean; actorUserId: string },
  now = new Date(),
): PortResult<{ partyId: string; doNotContact: boolean }> {
  const party = partyById(sqlite, input.partyId);
  if (!party) return fail('conflict', 'party not found');
  return withTx(sqlite, (tx) => {
    updateParty(tx.sqlite, input.partyId, { doNotContact: input.doNotContact }, now);
    appendAudit(
      tx,
      {
        moduleId: 'crm',
        actorUserId: input.actorUserId,
        action: 'crm.party.do_not_contact',
        entityType: 'party',
        entityId: input.partyId,
        metadata: { doNotContact: input.doNotContact },
      },
      now,
    );
    return ok({ partyId: input.partyId, doNotContact: doNotContact(tx.sqlite, input.partyId) });
  });
}

export function setLastContact(
  sqlite: Database.Database,
  input: { partyId: string; at: string },
): void {
  sqlite.prepare('UPDATE crm_profiles SET last_contact_at = ?, updated_at = ? WHERE party_id = ?').run(
    input.at,
    new Date().toISOString(),
    input.partyId,
  );
}

/**
 * CM-01: a customer party without a profile gets a lead profile the first time
 * CRM lists customers. This covers a party created in Sales or tagged as a
 * customer in Core without a runtime import from those modules.
 */
export function provisionCustomerProfiles(sqlite: Database.Database, now = new Date()): number {
  const parties = sqlite
    .prepare(
      `SELECT p.id FROM core_parties p
       LEFT JOIN crm_profiles c ON c.party_id = p.id
       WHERE p.merged_into_id IS NULL AND p.type IN ('customer', 'both') AND c.id IS NULL
       ORDER BY p.created_at, p.id`,
    )
    .all() as Array<{ id: string }>;
  let created = 0;
  for (const party of parties) {
    const result = ensureProfile(sqlite, { partyId: party.id, source: 'auto', actorUserId: 'system' }, now);
    if (result.ok && result.data.created) created += 1;
  }
  return created;
}
