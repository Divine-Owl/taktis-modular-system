import type Database from 'better-sqlite3';
import type { CatalogPort } from '../../core/ports/catalog';
import type { LocationPort } from '../../core/ports/location';
import type { OrderPort } from '../../core/ports/order';
import { ok, type PortResult } from '../../core/ports/result';
import type { StockPort } from '../../core/ports/stock';
import { getSettings } from '../../core/settings/settings';
import { normalizeQuestion } from './faq';

export type AnswerKind = 'order' | 'stock' | 'settings' | 'crisis' | 'unknown';

export interface Answer {
  kind: AnswerKind;
  answer: string;
  source: string;
  /** False when the question needed a module or a record that is not there. */
  available: boolean;
}

export interface AnswerPorts {
  orders?: OrderPort;
  stock?: StockPort;
  locations?: LocationPort;
  catalog?: CatalogPort;
}

export interface AnswerContext {
  partyId?: string | null;
}

const CRISIS_PHRASES = [
  'bunuh diri',
  'ingin mati',
  'mau mati',
  'akhiri hidup',
  'mengakhiri hidup',
  'melukai diri',
  'menyakiti diri',
  'suicide',
  'kill myself',
  'end my life',
  'self harm',
  'self-harm',
  'hurt myself',
];

function isCrisisText(normalized: string): boolean {
  return CRISIS_PHRASES.some((phrase) => normalized.includes(phrase));
}

const CRISIS_RESPONSE =
  'Kami peduli dengan keselamatan Anda. Jika Anda sedang mengalami tekanan berat atau pikiran untuk menyakiti diri sendiri, segera hubungi layanan bantuan darurat: Kementerian Kesehatan RI 119 ext. 8 atau Halo Kemenkes 1500-567, serta Into The Light Indonesia (intothelightid.org). Jika dalam bahaya segera, hubungi 112 atau datangi IGD terdekat.';

const ORDER_WORDS = new Set(['pesanan', 'order', 'status', 'resi', 'pengiriman', 'kirim', 'tracking', 'paket']);
const STOCK_WORDS = new Set(['stok', 'tersedia', 'ready', 'sisa', 'persediaan']);
const SETTINGS_WORDS = new Set([
  'alamat',
  'lokasi',
  'jam',
  'buka',
  'tutup',
  'operasional',
  'telepon',
  'kontak',
  'nomor',
  'dimana',
  'where',
]);

function hasWord(tokens: string[], words: Set<string>): boolean {
  return tokens.some((token) => words.has(token));
}

function rupiah(value: number): string {
  return `Rp${value.toLocaleString('id-ID')}`;
}

function unavailable(kind: AnswerKind, source: string, message: string): PortResult<Answer> {
  return ok({ kind, answer: message, source, available: false });
}

/**
 * CB-05: answers read provider modules through their ports. An absent module
 * says so; it never guesses. Every answer names the source it used.
 */
export async function answerQuestion(
  sqlite: Database.Database,
  question: string,
  context: AnswerContext,
  ports: AnswerPorts,
): Promise<PortResult<Answer>> {
  const normalized = normalizeQuestion(question);
  if (isCrisisText(normalized)) {
    return ok({ kind: 'crisis', answer: CRISIS_RESPONSE, source: 'Safety.CrisisGuardrail', available: true });
  }
  const tokens = normalized.split(' ').filter((token) => token !== '');

  if (hasWord(tokens, ORDER_WORDS)) return answerOrder(context, ports);
  if (hasWord(tokens, STOCK_WORDS)) return answerStock(question, tokens, ports);
  if (hasWord(tokens, SETTINGS_WORDS)) return answerSettings(sqlite, tokens);
  return ok({ kind: 'unknown', answer: '', source: 'none', available: false });
}

async function answerOrder(context: AnswerContext, ports: AnswerPorts): Promise<PortResult<Answer>> {
  const source = 'Sales.OrderPort';
  if (!ports.orders) return unavailable('order', source, 'Pengecekan pesanan belum tersedia karena modul Sales belum terpasang.');
  if (!context.partyId) {
    return unavailable('order', source, 'Sebutkan nomor pesanan agar status bisa dicek.');
  }
  const listed = await ports.orders.listByParty(context.partyId, 5);
  if (!listed.ok) {
    return unavailable('order', source, 'Pengecekan pesanan sedang tidak tersedia. Coba lagi nanti.');
  }
  if (listed.data.length === 0) {
    return ok({ kind: 'order', answer: 'Belum ada pesanan yang tercatat untuk nomor ini.', source, available: true });
  }
  const latest = listed.data[0];
  const paid = latest.status === 'paid' || latest.status === 'fulfilled';
  return ok({
    kind: 'order',
    answer: `Pesanan terakhir ${latest.orderId}: status ${latest.status}, total ${rupiah(latest.total)}, ${
      paid ? 'sudah dibayar' : 'belum lunas'
    }. Sumber: data pesanan.`,
    source,
    available: true,
  });
}

async function answerStock(question: string, tokens: string[], ports: AnswerPorts): Promise<PortResult<Answer>> {
  const source = 'Warehouse.StockPort';
  if (!ports.stock || !ports.locations || !ports.catalog) {
    return unavailable('stock', source, 'Data stok belum tersedia karena modul Warehouse belum terpasang.');
  }

  let productId: string | null = null;
  let productName = '';
  let unit = '';
  for (const token of tokens) {
    if (token.length < 2) continue;
    const found = await (ports.catalog as CatalogPort).getBySku(token);
    if (found.ok) {
      productId = found.data.productId;
      productName = found.data.name;
      unit = found.data.unit;
      break;
    }
  }
  if (!productId) {
    return ok({
      kind: 'stock',
      answer: 'Sebutkan SKU produk agar stok bisa dicek. Sumber: data stok.',
      source,
      available: true,
    });
  }

  const location = await (ports.locations as LocationPort).default();
  if (!location.ok) {
    return unavailable('stock', source, 'Lokasi stok belum tersedia. Coba lagi nanti.');
  }
  const availability = await (ports.stock as StockPort).getAvailability(productId, location.data.locationId);
  if (!availability.ok || availability.data.available === null || availability.data.available === undefined) {
    return unavailable('stock', source, 'Data stok sedang tidak tersedia. Coba lagi nanti.');
  }
  return ok({
    kind: 'stock',
    answer: `${productName}: ${availability.data.available} ${unit} tersedia di ${location.data.name}. Sumber: data stok per ${location.data.name}.`,
    source,
    available: true,
  });
}

function answerSettings(sqlite: Database.Database, tokens: string[]): PortResult<Answer> {
  const source = 'Core.settings';
  const business = getSettings(sqlite);
  const set = new Set(tokens);
  const parts: string[] = [];

  if (set.has('alamat') || set.has('lokasi') || set.has('dimana')) {
    parts.push(business.address ? `Alamat: ${business.address}.` : 'Alamat belum diatur di pengaturan.');
  }
  if (set.has('telepon') || set.has('kontak') || set.has('nomor')) {
    parts.push(business.phone ? `Telepon: ${business.phone}.` : 'Nomor telepon belum diatur di pengaturan.');
  }
  if (set.has('jam') || set.has('buka') || set.has('tutup') || set.has('operasional')) {
    parts.push('Jam operasional belum diatur di pengaturan.');
  }
  if (parts.length === 0) {
    parts.push(`${business.name}${business.address ? `, ${business.address}` : ''}.`);
  }
  return ok({ kind: 'settings', answer: `${parts.join(' ')} Sumber: pengaturan usaha.`, source, available: true });
}
