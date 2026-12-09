import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type Database from 'better-sqlite3';
import { hashPassword } from '../src/core/auth/password';
import { createSession, SESSION_COOKIE } from '../src/core/auth/sessions';
import { runBackup, type BackupManifest } from '../src/core/backup/backup';
import { listProducts } from '../src/core/catalog/catalog';
import { openDatabase } from '../src/core/db/client';
import { runMigrations, type MigrationRoot } from '../src/core/db/migrate';
import { confirmOrder } from '../src/modules/sales/confirm';
import { listOrders } from '../src/modules/sales/orders';
import { salesTotals } from '../src/modules/sales/reports';
import { createLocationPort } from '../src/modules/warehouse/ports/location';
import { createStockPort } from '../src/modules/warehouse/ports/stock';
import { movementHistory, stockValuation } from '../src/modules/warehouse/reports';

type Sqlite = Database.Database;
type Kind = 'list' | 'confirm';
type Size = 'small' | 'full';

const BASE_MS = Date.UTC(2025, 0, 1);
const CONCURRENCY = 10;
const LIST_P95_MS = 300;
const CONFIRM_P95_MS = 800;
const STOCK_PAGE = 200;
const BUSY_PATTERN = /SQLITE_BUSY|database is locked/i;
const LOAD_OWNER_EMAIL = 'load-owner@taktis.local';
const SEED_PASSWORD = 'load-test-only';

interface TargetSize {
  users: number;
  products: number;
  parties: number;
  orders: number;
  movements: number;
  movementsPerProduct: number;
  drafts: number;
}

const SMALL: TargetSize = {
  users: 10,
  products: 100,
  parties: 50,
  orders: 500,
  movements: 1000,
  movementsPerProduct: 10,
  drafts: 100,
};

const FULL: TargetSize = {
  users: 50,
  products: 10000,
  parties: 2000,
  orders: 50000,
  movements: 100000,
  movementsPerProduct: 10,
  drafts: 1000,
};

const SAMPLES: Record<Size, { list: number; confirm: number }> = {
  small: { list: 40, confirm: 40 },
  full: { list: 200, confirm: 400 },
};

interface Options {
  size: Size;
  keep: boolean;
  seed: boolean;
  baseUrl: string | null;
  help: boolean;
}

interface SeedResult {
  counts: Record<string, number>;
  draftOrderIds: string[];
  ownerUserId: string;
}

interface PathResult {
  name: string;
  kind: Kind;
  samples: number;
  errors: number;
  sqliteBusy: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  thresholdMs: number;
  pass: boolean;
  failures: string[];
}

interface BackupResult {
  ok: boolean;
  error: string | null;
  ms: number;
  bytes: number | null;
  manifest: boolean;
  writes: number;
  writeErrors: number;
  requests: number;
  requestErrors: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    size: 'small',
    keep: false,
    seed: false,
    baseUrl: process.env.BASE_URL ? process.env.BASE_URL.replace(/\/+$/, '') : null,
    help: false,
  };
  for (const arg of argv) {
    if (arg === '--small') options.size = 'small';
    else if (arg === '--full') options.size = 'full';
    else if (arg === '--keep') options.keep = true;
    else if (arg === '--seed') options.seed = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function usage(): void {
  process.stderr.write(
    [
      'usage: tsx scripts/load.ts [--small|--full] [--keep] [--seed]',
      '',
      '  --small   fast smoke, default (10 users, 100 products, 500 orders, 1k movements)',
      '  --full    documented target (50 users, 10k products, 50k orders, 100k movements)',
      '  --keep    keep the temporary database and backup directory',
      '  --seed    HTTP mode only: migrate and seed DATABASE_URL before measuring',
      '',
      '  in-process: tsx scripts/load.ts --full',
      '  http:       BASE_URL=http://127.0.0.1:3000 DATABASE_URL=/data/taktis.db tsx scripts/load.ts --full',
      '',
    ].join('\n'),
  );
}

function iso(offsetMs: number): string {
  return new Date(BASE_MS + offsetMs).toISOString();
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function migrationRoots(): MigrationRoot[] {
  const root = join(import.meta.dirname, '..', 'drizzle');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => statSync(join(root, name)).isDirectory())
    .sort()
    .map((module) => ({ module, dir: join(root, module) }));
}

function countRows(sqlite: Sqlite, table: string): number {
  const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

function seedDatabase(sqlite: Sqlite, target: TargetSize): SeedResult {
  const passwordHash = hashPassword(SEED_PASSWORD);
  const stamp = iso(0);

  sqlite
    .prepare(
      `INSERT INTO core_businesses (id, name, address, phone, currency, timezone, tax_rate_bp, receipt_header, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run('business', 'TAKTIS Load Test', null, null, 'IDR', 'Asia/Jakarta', 0, null, stamp, stamp);

  const insertUser = sqlite.prepare(
    `INSERT INTO core_users (id, business_id, email, password_hash, name, role, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const usersTx = sqlite.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const n = i + 1;
      const ts = iso(n * 1000);
      insertUser.run(
        `user-${pad(n, 6)}`,
        'business',
        i === 0 ? LOAD_OWNER_EMAIL : `load-staff${pad(n, 4)}@taktis.local`,
        passwordHash,
        i === 0 ? 'Load Owner' : `Load Staff ${pad(n, 4)}`,
        i === 0 ? 'owner' : 'staff',
        ts,
        ts,
      );
    }
  });
  for (let from = 0; from < target.users; from += 500) {
    usersTx(from, Math.min(from + 500, target.users));
  }

  const insertProduct = sqlite.prepare(
    `INSERT INTO core_products (id, sku, name, unit, category, hpp_idr, price_idr, barcode, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const productIds: string[] = [];
  const productSkus: string[] = [];
  const productNames: string[] = [];
  const productPrices: number[] = [];
  const productHpps: number[] = [];
  const productsTx = sqlite.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const n = i + 1;
      const id = `prd-${pad(n, 6)}`;
      const sku = `SKU-${pad(n, 6)}`;
      const name = `Produk ${pad(n, 6)}`;
      const hpp = 1000 + (i % 500) * 10;
      const price = hpp + 500 + (i % 250) * 10;
      const ts = iso(i * 100);
      insertProduct.run(id, sku, name, 'pcs', `Kategori ${pad((i % 20) + 1, 2)}`, hpp, price, null, ts, ts);
      productIds.push(id);
      productSkus.push(sku);
      productNames.push(name);
      productPrices.push(price);
      productHpps.push(hpp);
    }
  });
  for (let from = 0; from < target.products; from += 1000) {
    productsTx(from, Math.min(from + 1000, target.products));
  }

  const insertParty = sqlite.prepare(
    `INSERT INTO core_parties (id, type, name, phone, email, address, tags, do_not_contact, merged_into_id, created_at, updated_at)
     VALUES (?, 'customer', ?, ?, NULL, NULL, '[]', 0, NULL, ?, ?)`,
  );
  const partiesTx = sqlite.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const n = i + 1;
      const ts = iso(i * 500);
      insertParty.run(`party-${pad(n, 5)}`, `Pelanggan ${pad(n, 5)}`, `+62812${pad(n, 7)}`, ts, ts);
    }
  });
  for (let from = 0; from < target.parties; from += 1000) {
    partiesTx(from, Math.min(from + 1000, target.parties));
  }

  const insertChannel = sqlite.prepare(
    `INSERT INTO sales_channels (id, name, type, fee_percent_bp, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
  );
  const channels = [
    { id: 'ch-offline', feeBp: 0 },
    { id: 'ch-marketplace', feeBp: 200 },
    { id: 'ch-whatsapp', feeBp: 0 },
  ];
  insertChannel.run('ch-offline', 'Offline', 'offline', 0, stamp, stamp);
  insertChannel.run('ch-marketplace', 'Marketplace', 'marketplace', 200, stamp, stamp);
  insertChannel.run('ch-whatsapp', 'WhatsApp', 'whatsapp', 0, stamp, stamp);

  const onHand = target.movementsPerProduct * 40;
  const insertMovement = sqlite.prepare(
    `INSERT INTO wh_stock_movements
       (id, product_id, location_id, delta, reason, source_type, source_id, idempotency_key, actor_user_id, note, created_at)
     VALUES (?, ?, 'loc-utama', ?, ?, 'seed', ?, ?, 'user-000001', NULL, ?)`,
  );
  const movementsTx = sqlite.transaction((from: number, to: number) => {
    for (let index = from; index < to; index++) {
      const product = Math.floor(index / target.movementsPerProduct);
      const step = index % target.movementsPerProduct;
      const inbound = step % 2 === 0;
      const productId = productIds[product];
      insertMovement.run(
        `mv-${pad(index + 1, 7)}`,
        productId,
        inbound ? 100 : -20,
        inbound ? 'opening' : 'adjustment',
        productId,
        `seed:${productId}:${step}`,
        iso(index * 1000),
      );
    }
  });
  for (let from = 0; from < target.movements; from += 1000) {
    movementsTx(from, Math.min(from + 1000, target.movements));
  }

  const insertLevel = sqlite.prepare(
    `INSERT INTO wh_stock_levels (location_id, product_id, on_hand, reserved, min_stock, updated_at)
     VALUES ('loc-utama', ?, ?, 0, 5, ?)
     ON CONFLICT(location_id, product_id) DO UPDATE SET on_hand = excluded.on_hand, updated_at = excluded.updated_at`,
  );
  const levelsTx = sqlite.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++) {
      insertLevel.run(productIds[i], onHand, iso(i * 100));
    }
  });
  for (let from = 0; from < target.products; from += 1000) {
    levelsTx(from, Math.min(from + 1000, target.products));
  }

  const insertOrder = sqlite.prepare(
    `INSERT INTO sales_orders
       (id, number, party_id, channel_id, status, subtotal_idr, discount_idr, fee_idr, hpp_idr, total_idr,
        net_profit_idr, source, stock_verified, location_id, reservation_id, note, created_by, created_at, updated_at,
        confirmed_at, paid_at, fulfilled_at, cancelled_at, cancel_reason)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'seed', ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );
  const insertItem = sqlite.prepare(
    `INSERT INTO sales_order_items
       (id, order_id, product_id, sku_snapshot, name_snapshot, qty, unit_price_idr, unit_hpp_idr, discount_idr,
        line_total_idr, price_overridden)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0)`,
  );
  const draftOrderIds: string[] = [];
  const ordersTx = sqlite.transaction((from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const n = i + 1;
      const id = `so-${pad(n, 8)}`;
      const draft = i >= target.orders - target.drafts;
      const cancelled = !draft && i % 10 === 9;
      const fulfilled = !draft && !cancelled && i % 10 >= 7;
      const status = draft ? 'draft' : cancelled ? 'cancelled' : fulfilled ? 'fulfilled' : 'paid';

      const p1 = (i * 2) % target.products;
      const p2 = (i * 2 + 1) % target.products;
      const q1 = 1 + (i % 3);
      const q2 = 1 + ((i + 1) % 3);
      const line1 = q1 * productPrices[p1];
      const line2 = q2 * productPrices[p2];
      const subtotal = line1 + line2;
      const hpp = q1 * productHpps[p1] + q2 * productHpps[p2];
      const channel = channels[i % channels.length];
      const fee = Math.round((subtotal * channel.feeBp) / 10000);
      const offset = i * 60_000;

      insertOrder.run(
        id,
        `SO-${pad(n, 8)}`,
        `party-${pad((i % target.parties) + 1, 5)}`,
        channel.id,
        status,
        subtotal,
        fee,
        hpp,
        subtotal,
        subtotal - hpp - fee,
        draft ? 0 : 1,
        draft ? null : 'loc-utama',
        `user-${pad((i % target.users) + 1, 6)}`,
        iso(offset),
        iso(offset + 600_000),
        draft ? null : iso(offset + 120_000),
        status === 'paid' || status === 'fulfilled' ? iso(offset + 300_000) : null,
        fulfilled ? iso(offset + 600_000) : null,
        cancelled ? iso(offset + 300_000) : null,
      );

      insertItem.run(
        `soi-${pad(n, 8)}-1`,
        id,
        productIds[p1],
        productSkus[p1],
        productNames[p1],
        q1,
        productPrices[p1],
        productHpps[p1],
        line1,
      );
      insertItem.run(
        `soi-${pad(n, 8)}-2`,
        id,
        productIds[p2],
        productSkus[p2],
        productNames[p2],
        q2,
        productPrices[p2],
        productHpps[p2],
        line2,
      );

      if (draft) draftOrderIds.push(id);
    }
  });
  for (let from = 0; from < target.orders; from += 500) {
    ordersTx(from, Math.min(from + 500, target.orders));
  }

  return {
    counts: {
      core_businesses: countRows(sqlite, 'core_businesses'),
      core_users: countRows(sqlite, 'core_users'),
      core_products: countRows(sqlite, 'core_products'),
      core_parties: countRows(sqlite, 'core_parties'),
      wh_stock_levels: countRows(sqlite, 'wh_stock_levels'),
      wh_stock_movements: countRows(sqlite, 'wh_stock_movements'),
      sales_orders: countRows(sqlite, 'sales_orders'),
      sales_order_items: countRows(sqlite, 'sales_order_items'),
    },
    draftOrderIds,
    ownerUserId: 'user-000001',
  };
}

async function pool(total: number, concurrency: number, task: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < Math.max(1, Math.min(concurrency, total)); w++) {
    workers.push(
      (async () => {
        for (;;) {
          const index = next;
          next += 1;
          if (index >= total) return;
          await task(index);
        }
      })(),
    );
  }
  await Promise.all(workers);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function record(
  name: string,
  kind: Kind,
  samples: number[],
  errors: number,
  sqliteBusy: number,
  failures: string[],
): PathResult {
  const sorted = [...samples].sort((a, b) => a - b);
  const thresholdMs = kind === 'list' ? LIST_P95_MS : CONFIRM_P95_MS;
  const p95 = round(percentile(sorted, 95));
  return {
    name,
    kind,
    samples: sorted.length,
    errors,
    sqliteBusy,
    p50: round(percentile(sorted, 50)),
    p95,
    p99: round(percentile(sorted, 99)),
    max: round(sorted.length === 0 ? 0 : sorted[sorted.length - 1]),
    thresholdMs,
    pass: sorted.length > 0 && errors === 0 && p95 < thresholdMs,
    failures,
  };
}

async function measure(
  name: string,
  kind: Kind,
  total: number,
  call: (index: number) => Promise<unknown>,
  validate: (value: unknown) => void,
): Promise<PathResult> {
  const samples: number[] = [];
  let errors = 0;
  let sqliteBusy = 0;
  const failures: string[] = [];

  await pool(total, CONCURRENCY, async (index) => {
    const started = performance.now();
    try {
      const value = await call(index);
      validate(value);
      samples.push(performance.now() - started);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors += 1;
      if (BUSY_PATTERN.test(message)) sqliteBusy += 1;
      if (failures.length < 5) failures.push(message);
    }
  });

  return record(name, kind, samples, errors, sqliteBusy, failures);
}

function expectRows(value: unknown, label: string): void {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label} returned no rows`);
}

function startConfirmWriters(
  sqlite: Sqlite,
  draftOrderIds: string[],
  ports: { location: ReturnType<typeof createLocationPort>; stock: ReturnType<typeof createStockPort> },
  actorUserId: string,
): { writers: Array<Promise<void>>; counters: { writes: number; writeErrors: number } } {
  const counters = { writes: 0, writeErrors: 0 };
  let cursor = 0;
  const writers: Array<Promise<void>> = [];
  for (let w = 0; w < Math.min(4, draftOrderIds.length); w++) {
    writers.push(
      (async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= draftOrderIds.length) return;
          try {
            const result = await confirmOrder(sqlite, ports, { orderId: draftOrderIds[index], actorUserId });
            if (result.ok) counters.writes += 1;
            else counters.writeErrors += 1;
          } catch {
            counters.writeErrors += 1;
          }
          await new Promise<void>((done) => setImmediate(done));
        }
      })(),
    );
  }
  return { writers, counters };
}

async function backupWithWriters(
  sqlite: Sqlite,
  backupSqlite: Sqlite,
  outDir: string,
  draftOrderIds: string[],
  ports: { location: ReturnType<typeof createLocationPort>; stock: ReturnType<typeof createStockPort> },
  actorUserId: string,
): Promise<BackupResult> {
  const { writers, counters } = startConfirmWriters(sqlite, draftOrderIds, ports, actorUserId);
  await new Promise<void>((done) => setImmediate(done));

  const started = performance.now();
  const result = runBackup({ sqlite: backupSqlite, outDir });
  const ms = performance.now() - started;
  await Promise.all(writers);

  const manifest: BackupManifest | null = result.ok ? result.data : null;
  return {
    ok: result.ok,
    error: result.ok ? null : (result.message ?? result.reason),
    ms: round(ms),
    bytes: manifest ? manifest.database.bytes : null,
    manifest: manifest !== null,
    writes: counters.writes,
    writeErrors: counters.writeErrors,
    requests: 0,
    requestErrors: 0,
  };
}

async function backupWithHttpLoad(sqlite: Sqlite, outDir: string, baseUrl: string, cookie: string): Promise<BackupResult> {
  let requests = 0;
  let requestErrors = 0;
  let running = true;

  const loops = Array.from({ length: 4 }, () =>
    (async () => {
      while (running) {
        try {
          const response = await fetch(new URL('/api/warehouse/stock', baseUrl), { headers: { cookie } });
          await response.arrayBuffer();
          if (response.ok) requests += 1;
          else requestErrors += 1;
        } catch {
          requestErrors += 1;
        }
      }
    })(),
  );

  await new Promise<void>((done) => setTimeout(done, 50));
  const started = performance.now();
  const result = runBackup({ sqlite, outDir });
  const ms = performance.now() - started;
  running = false;
  await Promise.all(loops);

  const manifest: BackupManifest | null = result.ok ? result.data : null;
  return {
    ok: result.ok,
    error: result.ok ? null : (result.message ?? result.reason),
    ms: round(ms),
    bytes: manifest ? manifest.database.bytes : null,
    manifest: manifest !== null,
    writes: 0,
    writeErrors: 0,
    requests,
    requestErrors,
  };
}

async function httpJson(baseUrl: string, path: string, cookie: string): Promise<unknown> {
  const response = await fetch(new URL(path, baseUrl), { headers: { cookie } });
  if (!response.ok) throw new Error(`${path} responded ${response.status}`);
  return response.json();
}

function hasUsers(sqlite: Sqlite): boolean {
  try {
    const row = sqlite.prepare('SELECT COUNT(*) AS n FROM core_users').get() as { n: number };
    return row.n > 0;
  } catch {
    return false;
  }
}

function findOwnerId(sqlite: Sqlite): string | null {
  const preferred = sqlite.prepare('SELECT id FROM core_users WHERE email = ?').get(LOAD_OWNER_EMAIL) as
    | { id: string }
    | undefined;
  if (preferred) return preferred.id;
  const fallback = sqlite
    .prepare("SELECT id FROM core_users WHERE role = 'owner' AND active = 1 ORDER BY created_at, id LIMIT 1")
    .get() as { id: string } | undefined;
  return fallback ? fallback.id : null;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }

  const target = options.size === 'full' ? FULL : SMALL;
  const sampleCounts = SAMPLES[options.size];
  const mode: 'in-process' | 'http' = options.baseUrl ? 'http' : 'in-process';
  const runDir = mkdtempSync(join(tmpdir(), 'taktis-load-'));
  const externalDb = process.env.DATABASE_URL ? resolve(process.env.DATABASE_URL) : null;
  const dbPath = externalDb ?? join(runDir, 'taktis.db');
  const ownsDb = externalDb === null;
  const backupDir = join(runDir, 'backups');
  const willDelete = !options.keep && ownsDb;

  if (mode === 'http' && !externalDb) {
    rmSync(runDir, { recursive: true, force: true });
    throw new Error('HTTP mode needs DATABASE_URL pointing at the database the server uses');
  }

  process.stderr.write(`taktis load: mode=${mode} target=${options.size} db=${dbPath}\n`);

  if (externalDb) mkdirSync(dirname(externalDb), { recursive: true });
  const sqlite = openDatabase(dbPath);
  const paths: PathResult[] = [];
  const skipped: string[] =
    mode === 'http' ? ['sales.order.confirm: no HTTP route, use the in-process mode to measure it'] : [];
  let seed: SeedResult;
  let backup: BackupResult = {
    ok: false,
    error: null,
    ms: 0,
    bytes: null,
    manifest: false,
    writes: 0,
    writeErrors: 0,
    requests: 0,
    requestErrors: 0,
  };

  try {
    if (mode === 'in-process') {
      if (externalDb && hasUsers(sqlite)) {
        throw new Error(`DATABASE_URL already has users; point it at a fresh file or unset it (${externalDb})`);
      }
      runMigrations(sqlite, { roots: migrationRoots(), addons: [] });
      seed = seedDatabase(sqlite, target);
      process.stderr.write(
        `seeded ${target.users} users, ${target.products} products, ${target.orders} orders, ${target.movements} movements\n`,
      );
    } else if (options.seed) {
      if (hasUsers(sqlite)) throw new Error('HTTP --seed refused: the database already has users');
      runMigrations(sqlite, { roots: migrationRoots(), addons: [] });
      seed = seedDatabase(sqlite, target);
    } else {
      const ownerId = findOwnerId(sqlite);
      if (!ownerId) throw new Error('HTTP mode needs a seeded database; run once with --seed against DATABASE_URL');
      seed = { counts: {}, draftOrderIds: [], ownerUserId: ownerId };
    }

    if (mode === 'in-process') {
      const firstProduct = sqlite.prepare('SELECT id FROM core_products ORDER BY id LIMIT 1').get() as { id: string };
      const ports = { location: createLocationPort(sqlite), stock: createStockPort(sqlite) };

      for (let i = 0; i < 3; i++) {
        listProducts(sqlite, 100);
        listOrders(sqlite, 100);
        stockValuation(sqlite);
        movementHistory(sqlite, firstProduct.id, { limit: 200 });
        salesTotals(sqlite);
      }

      paths.push(
        await measure(
          'catalog.products.list',
          'list',
          sampleCounts.list,
          async () => listProducts(sqlite, 100),
          (value) => expectRows(value, 'listProducts'),
        ),
        await measure(
          'sales.orders.list',
          'list',
          sampleCounts.list,
          async () => listOrders(sqlite, 100),
          (value) => expectRows(value, 'listOrders'),
        ),
        await measure(
          'warehouse.stock.list',
          'list',
          sampleCounts.list,
          async () => stockValuation(sqlite, undefined, STOCK_PAGE),
          (value) => expectRows(value, 'stockValuation'),
        ),
        await measure(
          'warehouse.movements.history',
          'list',
          sampleCounts.list,
          async () => movementHistory(sqlite, firstProduct.id, { limit: 200 }),
          (value) => expectRows(value, 'movementHistory'),
        ),
        await measure(
          'sales.summary',
          'list',
          sampleCounts.list,
          async () => salesTotals(sqlite),
          (value) => {
            const totals = value as { orders: number };
            if (!Number.isInteger(totals.orders) || totals.orders <= 0) {
              throw new Error('salesTotals counted no orders');
            }
          },
        ),
      );

      const confirmSamples = Math.min(sampleCounts.confirm, seed.draftOrderIds.length);
      const confirmIds = seed.draftOrderIds.slice(0, confirmSamples);
      paths.push(
        await measure(
          'sales.order.confirm',
          'confirm',
          confirmSamples,
          async (index) => confirmOrder(sqlite, ports, { orderId: confirmIds[index], actorUserId: seed.ownerUserId }),
          (value) => {
            const result = value as { ok: boolean; data?: { status: string } };
            if (!result.ok) throw new Error('confirmOrder returned a failure');
            if (result.data?.status !== 'confirmed') throw new Error(`confirmOrder left status ${result.data?.status}`);
          },
        ),
      );

      const backupSqlite = openDatabase(dbPath);
      try {
        backup = await backupWithWriters(
          sqlite,
          backupSqlite,
          backupDir,
          seed.draftOrderIds.slice(confirmSamples),
          ports,
          seed.ownerUserId,
        );
      } finally {
        backupSqlite.close();
      }
    } else {
      const baseUrl = options.baseUrl as string;
      const token = createSession(sqlite, seed.ownerUserId, { userAgent: 'taktis-load' });
      const cookie = `${SESSION_COOKIE}=${token}`;

      paths.push(
        await measure(
          'http.warehouse.stock',
          'list',
          sampleCounts.list,
          async () => httpJson(baseUrl, '/api/warehouse/stock', cookie),
          (value) => expectRows((value as { rows?: unknown[] }).rows, 'GET /api/warehouse/stock'),
        ),
        await measure(
          'http.sales.summary',
          'list',
          sampleCounts.list,
          async () => httpJson(baseUrl, '/api/sales/summary', cookie),
          (value) => {
            const totals = value as { orders: number };
            if (!Number.isInteger(totals.orders) || totals.orders <= 0) throw new Error('summary counted no orders');
          },
        ),
      );

      backup = await backupWithHttpLoad(sqlite, backupDir, baseUrl, cookie);
    }

    const failed = paths.reduce((sum, path) => sum + path.errors, 0);
    const sqliteBusy = paths.reduce((sum, path) => sum + path.sqliteBusy, 0);
    const pass =
      paths.every((path) => path.pass) &&
      failed === 0 &&
      sqliteBusy === 0 &&
      backup.ok &&
      backup.writeErrors === 0 &&
      backup.requestErrors === 0;

    if (mode === 'in-process') sqlite.pragma('wal_checkpoint(TRUNCATE)');
    const bytes = existsSync(dbPath) ? statSync(dbPath).size : 0;

    const summary = {
      mode,
      target: options.size,
      layer:
        mode === 'in-process'
          ? 'service functions on one better-sqlite3 connection, no HTTP, no JSON serialization'
          : 'HTTP GET against the running Next server',
      command: `tsx scripts/load.ts ${process.argv.slice(2).join(' ')}`.trim(),
      database: { path: dbPath, bytes, deleted: willDelete },
      seed: seed.counts,
      load: {
        concurrency: CONCURRENCY,
        listSamples: sampleCounts.list,
        confirmSamples: paths.find((path) => path.kind === 'confirm')?.samples ?? 0,
      },
      thresholds: { listP95Ms: LIST_P95_MS, confirmP95Ms: CONFIRM_P95_MS },
      paths,
      requests: { succeeded: paths.reduce((sum, path) => sum + path.samples, 0), failed },
      sqliteBusy,
      backup,
      skipped,
      pass,
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (!pass) process.exitCode = 1;
  } finally {
    sqlite.close();
    if (!options.keep) rmSync(runDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`load failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});
