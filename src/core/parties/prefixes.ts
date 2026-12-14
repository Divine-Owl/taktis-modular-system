import type Database from 'better-sqlite3';
import type { PartyRow, ProductRow, SupplierPrefixRow } from '../db/schema/core';
import type { Tx } from '../ports/tx';

export type ResolvePrefixResult =
  | {
      matched: true;
      prefix: string;
      supplier: PartyRow;
    }
  | {
      matched: false;
      suggestedPrefix: string;
    };

export interface BindPrefixInput {
  prefix: string;
  partyId: string;
  createdBy?: string | null;
}

export interface NearDuplicateSuggestion {
  id: string;
  sku: string;
  name: string;
  similarity: number;
}

export interface ProductNameSuggestions {
  chips: string[];
  nearDuplicates: NearDuplicateSuggestion[];
}

export function normalizePrefix(raw: string): string {
  return raw.trim().toUpperCase();
}

export function suggestPrefixFromSku(sku: string): string {
  const upper = sku.trim().toUpperCase();
  if (upper === '') return '';
  const dashIdx = upper.indexOf('-');
  if (dashIdx > 0) return upper.slice(0, dashIdx + 1);
  const alpha = upper.match(/^[A-Z]+/);
  if (alpha) return `${alpha[0]}-`;
  return `${upper.slice(0, 3)}-`;
}

export function bindSupplierPrefix(
  tx: Tx,
  input: BindPrefixInput,
  now = new Date(),
): SupplierPrefixRow {
  const prefix = normalizePrefix(input.prefix);
  if (prefix === '') throw new Error('prefix is required');

  const party = tx.sqlite
    .prepare('SELECT * FROM core_parties WHERE id = ? AND merged_into_id IS NULL')
    .get(input.partyId) as PartyRow | undefined;
  if (!party) throw new Error(`supplier party not found: ${input.partyId}`);
  if (party.type !== 'supplier' && party.type !== 'both') {
    throw new Error(`party ${input.partyId} is not a supplier`);
  }

  const ts = now.toISOString();
  tx.sqlite
    .prepare(
      'INSERT INTO core_supplier_prefixes (prefix, party_id, created_by, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(prefix, input.partyId, input.createdBy ?? null, ts);

  return tx.sqlite
    .prepare('SELECT * FROM core_supplier_prefixes WHERE prefix = ?')
    .get(prefix) as SupplierPrefixRow;
}

export function resolveSupplierPrefix(
  sqlite: Database.Database,
  sku: string,
): ResolvePrefixResult {
  const normalizedSku = sku.trim().toUpperCase();
  if (normalizedSku === '') {
    return { matched: false, suggestedPrefix: '' };
  }

  const rows = sqlite
    .prepare(
      `SELECT sp.prefix, p.*
       FROM core_supplier_prefixes sp
       JOIN core_parties p ON p.id = sp.party_id
       WHERE p.merged_into_id IS NULL
       ORDER BY length(sp.prefix) DESC, sp.prefix ASC`,
    )
    .all() as Array<{ prefix: string } & PartyRow>;

  for (const row of rows) {
    if (normalizedSku.startsWith(row.prefix)) {
      const { prefix, ...supplier } = row;
      return {
        matched: true,
        prefix,
        supplier,
      };
    }
  }

  return {
    matched: false,
    suggestedPrefix: suggestPrefixFromSku(normalizedSku),
  };
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function compactAlnum(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function diceBigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      hits += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * hits) / (a.length - 1 + (b.length - 1));
}

function nameSimilarity(query: string, candidate: string): number {
  const compactQ = compactAlnum(query);
  const compactC = compactAlnum(candidate);
  if (compactQ === '' || compactC === '') return 0;
  if (compactQ === compactC) return 1;

  const qTokens = new Set(tokenize(query));
  const cTokens = new Set(tokenize(candidate));
  let intersection = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) intersection += 1;
  }
  const union = new Set([...qTokens, ...cTokens]).size;
  const jaccard = union === 0 ? 0 : intersection / union;
  const dice = diceBigramSimilarity(compactQ, compactC);
  return Math.max(jaccard, dice);
}

function supplierProducts(sqlite: Database.Database, supplierId?: string | null): ProductRow[] {
  if (!supplierId) {
    return sqlite
      .prepare('SELECT * FROM core_products WHERE active = 1 ORDER BY name LIMIT 200')
      .all() as ProductRow[];
  }

  const prefixes = (
    sqlite
      .prepare('SELECT prefix FROM core_supplier_prefixes WHERE party_id = ?')
      .all(supplierId) as Array<{ prefix: string }>
  ).map((r) => r.prefix);

  const byId = new Map<string, ProductRow>();
  for (const prefix of prefixes) {
    const rows = sqlite
      .prepare('SELECT * FROM core_products WHERE active = 1 AND upper(sku) LIKE ?')
      .all(`${prefix}%`) as ProductRow[];
    for (const row of rows) byId.set(row.id, row);
  }

  const hasReceipts = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wh_stock_receipts'")
    .get();
  if (hasReceipts) {
    const rows = sqlite
      .prepare(
        `SELECT DISTINCT p.*
         FROM core_products p
         JOIN wh_stock_receipt_lines l ON l.product_id = p.id
         JOIN wh_stock_receipts r ON r.id = l.receipt_id
         WHERE p.active = 1 AND r.supplier_party_id = ?`,
      )
      .all(supplierId) as ProductRow[];
    for (const row of rows) byId.set(row.id, row);
  }

  return Array.from(byId.values());
}

export function suggestProductNames(
  sqlite: Database.Database,
  input: { q: string; supplierId?: string | null; limit?: number },
): ProductNameSuggestions {
  const q = input.q.trim();
  const limit = input.limit ?? 10;
  const products = supplierProducts(sqlite, input.supplierId);

  const phraseCounts = new Map<string, number>();
  for (const product of products) {
    const words = product.name
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      phraseCounts.set(word, (phraseCounts.get(word) ?? 0) + 1);
      if (i + 1 < words.length) {
        const bigram = `${words[i]} ${words[i + 1]}`;
        phraseCounts.set(bigram, (phraseCounts.get(bigram) ?? 0) + 1);
      }
    }
  }

  const qLower = q.toLowerCase();
  const qTokens = tokenize(q);
  const chips = Array.from(phraseCounts.entries())
    .sort((a, b) => {
      const aMatch = qLower !== '' && (a[0].toLowerCase().includes(qLower) || qTokens.some((t) => a[0].toLowerCase().startsWith(t))) ? 1 : 0;
      const bMatch = qLower !== '' && (b[0].toLowerCase().includes(qLower) || qTokens.some((t) => b[0].toLowerCase().startsWith(t))) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      if (a[1] !== b[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    })
    .slice(0, limit)
    .map(([phrase]) => phrase);

  const nearDuplicates: NearDuplicateSuggestion[] =
    q === ''
      ? []
      : products
          .map((p) => ({
            id: p.id,
            sku: p.sku,
            name: p.name,
            similarity: Number(nameSimilarity(q, p.name).toFixed(3)),
          }))
          .filter((item) => item.similarity >= 0.65)
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, 5);

  return { chips, nearDuplicates };
}
