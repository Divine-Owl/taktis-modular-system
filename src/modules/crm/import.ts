import type Database from 'better-sqlite3';
import { createParty, findPartyByPhone } from '../../core/parties/parties';
import { normalizePhone } from '../../core/parties/phone';
import { withTx } from '../../core/db/tx';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { ensureProfile } from './profiles';

export type ImportRowStatus = 'ok' | 'duplicate' | 'error';

export interface ImportRow {
  line: number;
  name: string;
  phone: string;
  status: ImportRowStatus;
  message?: string;
}

export interface ImportResult {
  dryRun: boolean;
  committed: boolean;
  created: number;
  rows: ImportRow[];
  errors: number;
  duplicates: number;
}

export interface ImportInput {
  csv: string;
  dryRun?: boolean;
  strict?: boolean;
  actorUserId: string;
}

function splitLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      out.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  out.push(current);
  return out.map((value) => value.trim());
}

/**
 * CM-09: name and phone. Every phone is normalized, every duplicate is
 * reported, and a dry run never writes. In strict mode one bad row blocks the
 * whole commit; otherwise valid rows land and the report keeps the rest.
 */
export function importContacts(
  sqlite: Database.Database,
  input: ImportInput,
  now = new Date(),
): PortResult<ImportResult> {
  const lines = input.csv
    .split(/\r?\n/)
    .map((line, index) => ({ line, number: index + 1 }))
    .filter((entry) => entry.line.trim() !== '');
  if (lines.length === 0) return fail('conflict', 'csv is empty');

  const header = splitLine(lines[0].line).map((cell) => cell.toLowerCase());
  const nameIndex = header.indexOf('name');
  const phoneIndex = header.indexOf('phone');
  if (nameIndex === -1 || phoneIndex === -1) return fail('conflict', 'csv needs a name and phone header');

  const rows: ImportRow[] = [];
  const seen = new Set<string>();
  for (const entry of lines.slice(1)) {
    const cells = splitLine(entry.line);
    const name = (cells[nameIndex] ?? '').trim();
    const rawPhone = (cells[phoneIndex] ?? '').trim();
    if (name === '') {
      rows.push({ line: entry.number, name, phone: rawPhone, status: 'error', message: 'name is required' });
      continue;
    }
    const normalized = normalizePhone(rawPhone);
    if (!normalized.ok) {
      rows.push({
        line: entry.number,
        name,
        phone: rawPhone,
        status: 'error',
        message: `invalid phone (${normalized.reason})`,
      });
      continue;
    }
    const phone = normalized.value;
    if (seen.has(phone)) {
      rows.push({ line: entry.number, name, phone, status: 'duplicate', message: 'phone repeats inside the file' });
      continue;
    }
    seen.add(phone);
    const existing = findPartyByPhone(sqlite, phone);
    if (existing) {
      rows.push({ line: entry.number, name, phone, status: 'duplicate', message: `phone belongs to ${existing.name}` });
      continue;
    }
    rows.push({ line: entry.number, name, phone, status: 'ok' });
  }

  const errors = rows.filter((row) => row.status === 'error').length;
  const duplicates = rows.filter((row) => row.status === 'duplicate').length;
  const dryRun = input.dryRun ?? false;
  const strict = input.strict ?? false;

  if (strict && errors > 0) {
    return ok({ dryRun, committed: false, created: 0, rows, errors, duplicates });
  }
  if (dryRun) {
    return ok({ dryRun: true, committed: false, created: 0, rows, errors, duplicates });
  }

  let created = 0;
  return withTx(sqlite, (tx) => {
    for (const row of rows) {
      if (row.status !== 'ok') continue;
      const party = createParty(tx.sqlite, { name: row.name, phone: row.phone, type: 'customer' }, now);
      ensureProfile(tx.sqlite, { partyId: party.party.id, source: 'import', actorUserId: input.actorUserId }, now);
      created += 1;
    }
    return ok({ dryRun: false, committed: true, created, rows, errors, duplicates });
  });
}
