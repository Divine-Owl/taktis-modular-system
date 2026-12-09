import type Database from 'better-sqlite3';
import { withTx } from '../db/tx';
import { createParty } from '../parties/parties';
import { normalizePhone } from '../parties/phone';
import { parseCsv, type CsvError } from './csv';

export const PARTY_CSV_HEADER = ['name', 'phone', 'email', 'type', 'address', 'tags'];

export interface PartyImportRow {
  name: string;
  phone: string | null;
  email: string | null;
  type: 'customer' | 'supplier' | 'both';
  address: string | null;
  tags: string[];
}

export interface PartyImportResult {
  ok: boolean;
  imported: number;
  errors: CsvError[];
}

const VALID_TYPES = new Set(['customer', 'supplier', 'both']);

function parseTags(raw: string): string[] {
  return raw
    .split(';')
    .map((t) => t.trim())
    .filter((t) => t !== '');
}

/** Validates every row first. One bad row means zero rows are written. */
export function importParties(
  sqlite: Database.Database,
  csvText: string,
  now = new Date(),
): PartyImportResult {
  const parsed = parseCsv(csvText);
  const errors: CsvError[] = [...parsed.errors];

  if (parsed.header.length === 0) {
    return { ok: false, imported: 0, errors: [{ row: 0, message: 'missing header row' }] };
  }

  const index = new Map(parsed.header.map((name, i) => [name.trim().toLowerCase(), i]));
  if (!index.has('name')) {
    return { ok: false, imported: 0, errors: [{ row: 1, message: 'header must contain name' }] };
  }

  const rows: PartyImportRow[] = [];
  parsed.rows.forEach((cells, offset) => {
    const line = offset + 2;
    const get = (column: string): string => {
      const at = index.get(column);
      return at === undefined ? '' : (cells[at] ?? '').trim();
    };
    const name = get('name');
    if (name === '') {
      errors.push({ row: line, message: 'name is empty' });
      return;
    }
    const rawType = get('type').toLowerCase() || 'customer';
    if (!VALID_TYPES.has(rawType)) {
      errors.push({ row: line, message: `unknown type ${rawType}` });
      return;
    }
    const rawPhone = get('phone');
    let phone: string | null = null;
    if (rawPhone !== '') {
      const normalized = normalizePhone(rawPhone);
      if (!normalized.ok) {
        errors.push({ row: line, message: `invalid phone ${rawPhone}` });
        return;
      }
      phone = normalized.value;
    }
    rows.push({
      name,
      phone,
      email: get('email') || null,
      type: rawType as PartyImportRow['type'],
      address: get('address') || null,
      tags: parseTags(get('tags')),
    });
  });

  if (errors.length > 0) return { ok: false, imported: 0, errors };

  withTx(sqlite, () => {
    for (const row of rows) {
      createParty(
        sqlite,
        {
          name: row.name,
          phone: row.phone,
          email: row.email,
          type: row.type,
          address: row.address,
          tags: row.tags,
        },
        now,
      );
    }
  });

  return { ok: true, imported: rows.length, errors: [] };
}

export function exportParties(sqlite: Database.Database): Uint8Array {
  const rows = sqlite
    .prepare('SELECT name, phone, email, type, address, tags FROM core_parties WHERE merged_into_id IS NULL ORDER BY name')
    .all() as Array<{ name: string; phone: string | null; email: string | null; type: string; address: string | null; tags: string }>;

  const escape = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const lines = [PARTY_CSV_HEADER.join(',')];
  for (const row of rows) {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(row.tags) as unknown;
      if (Array.isArray(parsed)) tags = parsed.filter((v): v is string => typeof v === 'string');
    } catch {
      tags = [];
    }
    lines.push(
      [row.name, row.phone ?? '', row.email ?? '', row.type, row.address ?? '', tags.join(';')]
        .map(escape)
        .join(','),
    );
  }

  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const body = Buffer.from(lines.join('\r\n') + '\r\n', 'utf8');
  return new Uint8Array(Buffer.concat([bom, body]));
}
