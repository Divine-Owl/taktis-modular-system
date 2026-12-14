import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { PartyRow } from '../db/schema/core';
import { withTx } from '../db/tx';
import type { Tx } from '../ports/tx';
import { normalizePhone } from './phone';

export type PartyType = 'customer' | 'supplier' | 'both';

export interface CreatePartyInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  type?: PartyType;
  tags?: string[];
  doNotContact?: boolean;
}

export interface CreatePartyResult {
  party: PartyRow;
  duplicatePhoneOf: string | null;
}

export function createPartyInTx(
  tx: Tx,
  input: CreatePartyInput,
  now = new Date(),
): CreatePartyResult {
  const name = input.name.trim();
  if (name === '') throw new Error('party name is required');

  let phone: string | null = null;
  if (input.phone !== undefined && input.phone !== null && input.phone.trim() !== '') {
    const normalized = normalizePhone(input.phone);
    if (!normalized.ok) throw new Error(`invalid phone (${normalized.reason}): ${input.phone}`);
    phone = normalized.value;
  }

  const email = input.email?.trim().toLowerCase() || null;
  if (email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`invalid email: ${email}`);

  const duplicate =
    phone === null
      ? null
      : (tx.sqlite.prepare('SELECT id FROM core_parties WHERE phone = ? LIMIT 1').get(phone) as { id: string } | undefined);

  const id = randomUUID();
  const ts = now.toISOString();
  tx.sqlite
    .prepare(
      `INSERT INTO core_parties (id, type, name, phone, email, address, tags, do_not_contact, merged_into_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    )
    .run(
      id,
      input.type ?? 'customer',
      name,
      phone,
      email,
      input.address ?? null,
      JSON.stringify(input.tags ?? []),
      input.doNotContact ? 1 : 0,
      ts,
      ts,
    );

  return {
    party: tx.sqlite.prepare('SELECT * FROM core_parties WHERE id = ?').get(id) as PartyRow,
    duplicatePhoneOf: duplicate?.id ?? null,
  };
}

export function createParty(
  sqlite: Database.Database,
  input: CreatePartyInput,
  now = new Date(),
): CreatePartyResult {
  return withTx(sqlite, (tx) => createPartyInTx(tx, input, now));
}

export function findPartyById(sqlite: Database.Database, id: string): PartyRow | null {
  return (sqlite.prepare('SELECT * FROM core_parties WHERE id = ?').get(id) as PartyRow | undefined) ?? null;
}

export function findPartyByPhone(sqlite: Database.Database, phone: string): PartyRow | null {
  const normalized = normalizePhone(phone);
  if (!normalized.ok) return null;
  return (
    (sqlite.prepare('SELECT * FROM core_parties WHERE phone = ? AND merged_into_id IS NULL').get(normalized.value) as
      | PartyRow
      | undefined) ?? null
  );
}

export function findPartyByEmail(sqlite: Database.Database, email: string): PartyRow | null {
  const normalized = email.trim().toLowerCase();
  return (
    (sqlite
      .prepare('SELECT * FROM core_parties WHERE lower(email) = ? AND merged_into_id IS NULL')
      .get(normalized) as PartyRow | undefined) ?? null
  );
}

export function listParties(sqlite: Database.Database, limit = 100): PartyRow[] {
  return sqlite
    .prepare('SELECT * FROM core_parties WHERE merged_into_id IS NULL ORDER BY name LIMIT ?')
    .all(limit) as PartyRow[];
}

export function updateParty(
  sqlite: Database.Database,
  id: string,
  patch: Partial<CreatePartyInput>,
  now = new Date(),
): PartyRow {
  const current = findPartyById(sqlite, id);
  if (!current) throw new Error(`party not found: ${id}`);

  let phone = current.phone;
  if (patch.phone !== undefined) {
    if (patch.phone === null || patch.phone.trim() === '') {
      phone = null;
    } else {
      const normalized = normalizePhone(patch.phone);
      if (!normalized.ok) throw new Error(`invalid phone (${normalized.reason}): ${patch.phone}`);
      phone = normalized.value;
    }
  }

  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `UPDATE core_parties SET name = ?, phone = ?, email = ?, address = ?, type = ?, tags = ?, do_not_contact = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() ?? current.name,
        phone,
        patch.email === undefined ? current.email : (patch.email?.trim().toLowerCase() || null),
        patch.address === undefined ? current.address : patch.address,
        patch.type ?? current.type,
        patch.tags === undefined ? current.tags : JSON.stringify(patch.tags),
        patch.doNotContact === undefined ? current.do_not_contact : patch.doNotContact ? 1 : 0,
        now.toISOString(),
        id,
      );
  });
  return findPartyById(sqlite, id) as PartyRow;
}

export function tagsOf(row: PartyRow): string[] {
  try {
    const parsed = JSON.parse(row.tags) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}
