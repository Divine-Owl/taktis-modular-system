import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type Database from 'better-sqlite3';
import { createUser } from '../src/core/auth/login';
import { manifestPathFor, runBackup } from '../src/core/backup/backup';
import { restoreBackup } from '../src/core/backup/restore';
import { createProduct } from '../src/core/catalog/catalog';
import type { PartyRow, ProductRow } from '../src/core/db/schema/core';
import { openDatabase } from '../src/core/db/client';
import { runMigrations, type MigrationRoot } from '../src/core/db/migrate';
import { withTx } from '../src/core/db/tx';
import { createMessagingPort } from '../src/core/messaging/messaging';
import { createNotificationPort, type Alert } from '../src/core/notifications/notifications';
import { createParty } from '../src/core/parties/parties';
import { createCatalogPort, createPartyPort } from '../src/core/parties/ports';
import { getSettings, updateSettings } from '../src/core/settings/settings';
import type { PortResult } from '../src/core/ports/result';
import { conversationById, ingestInbound, registerChannel } from '../src/modules/chatbot/channel';
import { resolveInbound } from '../src/modules/chatbot/handoff';
import { createConversationPort } from '../src/modules/chatbot/ports/conversation';
import { sendReply } from '../src/modules/chatbot/window';
import { importContacts } from '../src/modules/crm/import';
import { customerTimeline } from '../src/modules/crm/timeline';
import { confirmOrder } from '../src/modules/sales/confirm';
import { issueInvoice } from '../src/modules/sales/invoice';
import { createOrder, getOrder } from '../src/modules/sales/orders';
import { createOrderPort } from '../src/modules/sales/ports/order';
import { recordPayment } from '../src/modules/sales/payments';
import { createStockAlertHook, stockAlertKey } from '../src/modules/warehouse/alerts';
import { getLevel, postMovement } from '../src/modules/warehouse/ledger';
import { DEFAULT_LOCATION_ID, ensureDefaultLocation, ensureLevels } from '../src/modules/warehouse/locations';
import { createLocationPort } from '../src/modules/warehouse/ports/location';
import { createStockPort } from '../src/modules/warehouse/ports/stock';

type Sqlite = Database.Database;

const TS = new Date('2026-12-10T09:00:00.000Z');
const OWNER_EMAIL = 'owner@pilot.local';
const ORDER_PHONE = '081200000200';
const WA_ACCOUNT = 'wa-pilot-001';
const STEP_COUNT = 13;
const MODULE_ORDER = ['core', 'warehouse', 'sales', 'crm', 'chatbot'];

interface StepResult {
  step: number;
  name: string;
  ms: number;
}

interface ProductSeed {
  sku: string;
  name: string;
  unit: string;
  hppIdr: number;
  priceIdr: number;
}

const PRODUCTS: ProductSeed[] = [
  { sku: 'PILOT-001', name: 'Kain Batik', unit: 'pcs', hppIdr: 30000, priceIdr: 50000 },
  { sku: 'PILOT-002', name: 'Baju Batik', unit: 'pcs', hppIdr: 45000, priceIdr: 80000 },
  { sku: 'PILOT-003', name: 'Sarung Tenun', unit: 'pcs', hppIdr: 60000, priceIdr: 110000 },
  { sku: 'PILOT-004', name: 'Selendang', unit: 'pcs', hppIdr: 25000, priceIdr: 45000 },
  { sku: 'PILOT-005', name: 'Ikat Kepala', unit: 'pcs', hppIdr: 8000, priceIdr: 15000 },
];

const OPENING_STOCK = [50, 40, 30, 20, 8];

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function expectOk<T>(result: PortResult<T>, label: string): T {
  if (!result.ok) {
    throw new Error(`${label}: ${result.reason}${result.message ? ` ${result.message}` : ''}`);
  }
  return result.data;
}

function countRows(sqlite: Sqlite, table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function migrationRoots(): MigrationRoot[] {
  const root = join(import.meta.dirname, '..', 'drizzle');
  ensure(existsSync(root), `drizzle directory missing: ${root}`);
  return MODULE_ORDER.map((module) => {
    const dir = join(root, module);
    ensure(existsSync(dir), `migration directory missing: ${dir}`);
    return { module, dir };
  });
}

function usage(): void {
  console.log('usage: npx tsx scripts/pilot.ts [--keep]');
  console.log('  --keep   leave the temp directory on disk');
  console.log('  PILOT_DIR sets the parent directory for the temp run directory.');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    return;
  }
  const unknown = argv.filter((arg) => arg !== '--keep');
  if (unknown.length > 0) throw new Error(`unknown argument: ${unknown[0]}`);
  const keep = argv.includes('--keep');

  const runParent = process.env.PILOT_DIR ? resolve(process.env.PILOT_DIR) : tmpdir();
  mkdirSync(runParent, { recursive: true });
  const runDir = mkdtempSync(join(runParent, 'taktis-pilot-'));
  const filesDir = join(runDir, 'files');
  mkdirSync(filesDir, { recursive: true });
  process.env.FILES_DIR = filesDir;

  const dbPath = join(runDir, 'pilot.db');
  const backupDir = join(runDir, 'backups');
  const restoreDir = join(runDir, 'restore');
  mkdirSync(restoreDir, { recursive: true });

  const sqlite = openDatabase(dbPath);
  const steps: StepResult[] = [];

  const step = async <T>(index: number, name: string, fn: () => T | Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      const value = await fn();
      const ms = Math.round(performance.now() - started);
      steps.push({ step: index, name, ms });
      console.log(`PILOT ${index} ${name} ok (${ms} ms)`);
      return value;
    } catch (error) {
      const ms = Math.round(performance.now() - started);
      const message = error instanceof Error ? error.message : String(error);
      console.log(`PILOT ${index} ${name} FAILED (${ms} ms): ${message}`);
      throw new Error(`step ${index} ${name} failed: ${message}`);
    }
  };

  try {
    runMigrations(sqlite, { roots: migrationRoots(), addons: [] });

    let products: ProductRow[] = [];
    let ownerId = '';
    let customer: PartyRow | null = null;
    let orderId = '';
    let orderTotal = 0;
    let backupFile = '';
    let backupSha = '';
    const alerts: Alert[] = [];
    const notifications = createNotificationPort(sqlite, { deliver: (alert) => alerts.push(alert), now: () => TS });
    const stock = createStockPort(sqlite);
    const messaging = createMessagingPort(sqlite, { now: () => TS });

    await step(1, 'onboarding', () => {
      // No setup/seed provisioning function is exported. The business row is
      // created by core settings; the owner row is created by createUser.
      getSettings(sqlite);
      updateSettings(
        sqlite,
        {
          name: 'Pilot Taktis',
          address: 'Jl. Pilot No. 1',
          phone: '+6221000001',
          timezone: 'Asia/Jakarta',
          taxRateBp: 0,
          receiptHeader: 'Terima kasih sudah berbelanja.',
        },
        TS,
      );
      ownerId = createUser(
        sqlite,
        { businessId: 'business', email: OWNER_EMAIL, name: 'Pilot Owner', password: 'pilot-pass', role: 'owner' },
        TS,
      );
      const business = sqlite.prepare('SELECT name FROM core_businesses WHERE id = ?').get('business') as {
        name: string;
      };
      ensure(business.name === 'Pilot Taktis', `business name is ${business.name}`);
      ensure(countRows(sqlite, 'core_users') === 1, 'expected exactly one owner user');
    });

    await step(2, 'product import', () => {
      products = PRODUCTS.map((seed) => createProduct(sqlite, seed, TS));
      ensure(products.length === 5, `created ${products.length} products, expected 5`);
      for (const product of products) {
        ensure(product.hpp_idr > 0, `${product.sku} has no HPP`);
        ensure(product.sku.startsWith('PILOT-'), `unexpected sku ${product.sku}`);
      }
    });

    await step(3, 'opening stock', () => {
      ensureDefaultLocation(sqlite, TS);
      ensureLevels(sqlite, DEFAULT_LOCATION_ID, TS);
      withTx(sqlite, (tx) => {
        products.forEach((product, index) => {
          expectOk(
            stock.receive(
              {
                productId: product.id,
                locationId: DEFAULT_LOCATION_ID,
                qty: OPENING_STOCK[index],
                reason: 'opening',
                refType: 'pilot_opening',
                refId: 'opening-1',
                idempotencyKey: `pilot:opening:${product.sku}`,
              },
              tx,
            ),
            `receive ${product.sku}`,
          );
        });
      });
      products.forEach((product, index) => {
        const level = getLevel(sqlite, DEFAULT_LOCATION_ID, product.id);
        ensure(level !== null, `no stock level for ${product.sku}`);
        ensure(level.on_hand === OPENING_STOCK[index], `${product.sku} on_hand ${level.on_hand}`);
      });
    });

    await step(4, 'order', async () => {
      const orderPorts = { catalog: createCatalogPort(sqlite), party: createPartyPort(sqlite) };
      customer = createParty(sqlite, { name: 'Budi Pilot', phone: ORDER_PHONE, type: 'customer' }, TS).party;
      const created = expectOk(
        await createOrder(
          sqlite,
          orderPorts,
          {
            party: { phone: ORDER_PHONE },
            lines: [
              { productId: products[0].id, qty: 2 },
              { productId: products[1].id, qty: 1 },
            ],
            actorUserId: ownerId,
            actorRole: 'owner',
            source: 'pilot',
            note: 'Pilot business day order',
          },
          TS,
        ),
        'create order',
      );
      ensure(created.subtotalIdr === 2 * PRODUCTS[0].priceIdr + PRODUCTS[1].priceIdr, 'unexpected subtotal');
      ensure(created.totalIdr > 0, 'order total is zero');

      const confirmed = expectOk(
        await confirmOrder(
          sqlite,
          { location: createLocationPort(sqlite), stock, messaging },
          { orderId: created.orderId, actorUserId: ownerId },
          TS,
        ),
        'confirm order',
      );
      ensure(confirmed.status === 'confirmed', `order is ${confirmed.status}`);
      ensure(confirmed.stockVerified, 'order was not stock verified');
      ensure(confirmed.reservationId !== null, 'confirm wrote no reservation');

      orderId = created.orderId;
      orderTotal = created.totalIdr;
      const stored = getOrder(sqlite, orderId);
      ensure(stored?.status === 'confirmed', 'stored order is not confirmed');
      ensure(countRows(sqlite, 'sales_order_items') === 2, 'order does not have two lines');
    });

    await step(5, 'payment', () => {
      const paid = expectOk(
        recordPayment(
          sqlite,
          {},
          { orderId, method: 'transfer', amountIdr: orderTotal, recordedBy: ownerId, paidAt: TS },
          TS,
        ),
        'record payment',
      );
      ensure(paid.summary.state === 'paid', `payment state is ${paid.summary.state}`);
      ensure(paid.summary.paidIdr === orderTotal, 'payment does not equal order total');
      ensure(getOrder(sqlite, orderId)?.status === 'paid', 'order did not reach paid');
    });

    await step(6, 'invoice', () => {
      const invoice = expectOk(issueInvoice(sqlite, orderId, TS), 'issue invoice');
      const order = getOrder(sqlite, orderId);
      ensure(order !== null, 'order missing after payment');
      ensure(invoice.total_idr === order.total_idr, `invoice ${invoice.total_idr} != order ${order.total_idr}`);
      ensure(invoice.total_idr === orderTotal, 'invoice total drifted from the created order');
    });

    await step(7, 'low-stock alert', () => {
      const target = products[4];
      const before = getLevel(sqlite, DEFAULT_LOCATION_ID, target.id);
      ensure(before !== null, `no level for ${target.sku}`);
      ensure(before.on_hand === OPENING_STOCK[4], `${target.sku} did not open at ${OPENING_STOCK[4]}`);

      // Sales has no fulfillment service that both consumes stock and passes the
      // level hook. The pilot posts the outbound movement a fulfillment posts,
      // with createStockAlertHook wired, so the sale edge is real.
      const hook = createStockAlertHook(notifications);
      withTx(sqlite, (tx) => {
        expectOk(
          postMovement(
            tx,
            {
              productId: target.id,
              locationId: DEFAULT_LOCATION_ID,
              delta: -4,
              reason: 'sale',
              sourceType: 'sales_order',
              sourceId: orderId,
              idempotencyKey: `pilot:low-stock:${target.sku}`,
              actorUserId: ownerId,
              note: 'Pilot sale of 4 units',
            },
            TS,
            hook,
          ),
          'low stock movement',
        );
      });

      const after = getLevel(sqlite, DEFAULT_LOCATION_ID, target.id);
      ensure(after !== null, `level disappeared for ${target.sku}`);
      ensure(after.on_hand === OPENING_STOCK[4] - 4, `${target.sku} on_hand ${after.on_hand}`);
      ensure(after.on_hand < after.min_stock, `${target.sku} did not cross min_stock ${after.min_stock}`);

      const low = alerts.filter((alert) => alert.condition === 'stock_low');
      ensure(low.length === 1, `expected one stock_low alert, got ${low.length}`);
      ensure(low[0].conditionKey === `${DEFAULT_LOCATION_ID}:${target.id}`, 'alert condition key mismatch');
      const state = sqlite
        .prepare('SELECT condition_key FROM core_alert_state WHERE condition_key = ?')
        .get(stockAlertKey(DEFAULT_LOCATION_ID, target.id)) as { condition_key: string } | undefined;
      ensure(state !== undefined, 'alert dedupe row was not written');
    });

    await step(8, 'customer import', () => {
      const csv = [
        'name,phone',
        'Sari Pilot,081200000301',
        'Dewi Pilot,081200000302',
        'Rina Pilot,081200000303',
        'Budi Duplikat,081200000200',
      ].join('\n');
      const imported = expectOk(importContacts(sqlite, { csv, actorUserId: ownerId }, TS), 'import contacts');
      ensure(imported.created === 3, `created ${imported.created} contacts, expected 3`);
      ensure(imported.duplicates === 1, `duplicates ${imported.duplicates}, expected 1`);
      ensure(imported.errors === 0, `errors ${imported.errors}, expected 0`);
      const states = imported.rows.map((row) => row.status);
      ensure(
        states.length === 4 && states.join(',') === 'ok,ok,ok,duplicate',
        `unexpected row states: ${states.join(',')}`,
      );
      ensure(countRows(sqlite, 'crm_profiles') === 3, 'import did not create three CRM profiles');
    });

    await step(9, 'timeline', async () => {
      const party = customer;
      ensure(party !== null, 'customer missing from step 4');
      const timeline = expectOk(
        await customerTimeline(sqlite, party.id, {
          orders: createOrderPort(sqlite),
          conversations: createConversationPort(sqlite),
        }),
        'customer timeline',
      );
      const orderEntry = timeline.find((entry) => entry.kind === 'order' && entry.id === orderId);
      ensure(orderEntry !== undefined, 'timeline does not include the pilot order');
    });

    await step(10, 'whatsapp mock', async () => {
      expectOk(registerChannel(sqlite, { channel: 'whatsapp', accountRef: WA_ACCOUNT }, TS), 'register channel');
      const ingested = expectOk(
        await ingestInbound(
          sqlite,
          {
            accountRef: WA_ACCOUNT,
            providerMessageId: 'wamid.pilot.1',
            fromHandle: ORDER_PHONE,
            customerName: 'Budi Pilot',
            text: 'jam buka toko',
            occurredAt: TS.toISOString(),
          },
          createPartyPort(sqlite),
          TS,
        ),
        'ingest inbound',
      );
      ensure(ingested.status === 'stored', `inbound status ${ingested.status}`);
      const conversationId = ingested.conversationId;
      ensure(conversationId !== undefined, 'inbound wrote no conversation');

      const answer = expectOk(
        await resolveInbound(
          sqlite,
          { conversationId, question: 'jam buka toko', actorUserId: ownerId, notifications },
          {
            orders: createOrderPort(sqlite),
            stock,
            locations: createLocationPort(sqlite),
            catalog: createCatalogPort(sqlite),
          },
          TS,
        ),
        'resolve inbound',
      );
      ensure(answer.status === 'answer', `bot resolved as ${answer.status}`);

      const reply = expectOk(
        sendReply(
          sqlite,
          {
            conversationId,
            body: answer.answer,
            actorUserId: ownerId,
            idempotencyKey: `pilot:reply:${conversationId}`,
            senderType: 'bot',
          },
          messaging,
          TS,
        ),
        'send bot reply',
      );
      ensure(reply.message.direction === 'outbound', 'bot reply is not outbound');
      ensure(reply.message.sender_type === 'bot', `sender type is ${reply.message.sender_type}`);
      const outbound = (
        sqlite
          .prepare("SELECT COUNT(*) AS n FROM bot_messages WHERE conversation_id = ? AND sender_type = 'bot'")
          .get(conversationId) as { n: number }
      ).n;
      ensure(outbound === 1, `expected one bot reply, got ${outbound}`);
    });

    await step(11, 'handoff', async () => {
      const ingested = expectOk(
        await ingestInbound(
          sqlite,
          {
            accountRef: WA_ACCOUNT,
            providerMessageId: 'wamid.pilot.2',
            fromHandle: ORDER_PHONE,
            customerName: 'Budi Pilot',
            text: 'berapa ongkir ke luar pulau',
            occurredAt: TS.toISOString(),
          },
          createPartyPort(sqlite),
          TS,
        ),
        'ingest handoff message',
      );
      ensure(ingested.status === 'stored', `handoff inbound status ${ingested.status}`);
      const conversationId = ingested.conversationId;
      ensure(conversationId !== undefined, 'handoff inbound wrote no conversation');

      const resolved = expectOk(
        await resolveInbound(
          sqlite,
          { conversationId, question: 'berapa ongkir ke luar pulau', actorUserId: ownerId, notifications },
          {
            orders: createOrderPort(sqlite),
            stock,
            locations: createLocationPort(sqlite),
            catalog: createCatalogPort(sqlite),
          },
          TS,
        ),
        'resolve unmatched question',
      );
      ensure(resolved.status === 'handoff', `unmatched question resolved as ${resolved.status}`);
      const conversation = conversationById(sqlite, conversationId);
      ensure(conversation !== null, 'conversation disappeared');
      ensure(conversation.status === 'needs_human', `conversation status is ${conversation.status}`);
    });

    await step(12, 'backup', () => {
      const backup = expectOk(
        runBackup({ sqlite, outDir: backupDir, filesDir, now: TS, notify: (alert) => alerts.push(alert) }),
        'backup',
      );
      backupFile = join(backupDir, backup.database.path);
      backupSha = backup.database.sha256;
      ensure(existsSync(backupFile), `backup file missing: ${backupFile}`);
      ensure(backup.database.bytes > 0, 'backup file is empty');
      const digest = createHash('sha256').update(readFileSync(backupFile)).digest('hex');
      ensure(digest === backupSha, 'backup checksum does not match the manifest');
      const manifestFile = manifestPathFor(backupFile);
      ensure(existsSync(manifestFile), `backup manifest missing: ${manifestFile}`);
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { database: { sha256: string } };
      ensure(manifest.database.sha256 === digest, 'manifest checksum does not match the file');
    });

    await step(13, 'restore', () => {
      ensure(backupFile !== '', 'backup missing from step 12');
      const target = join(restoreDir, 'pilot-restored.db');
      const restored = expectOk(restoreBackup({ backupPath: backupFile, targetPath: target }), 'restore');
      ensure(restored.health.ok, 'restored database is not healthy');
      ensure(restored.health.db.ok, 'restored database failed the db check');
      const reopened = openDatabase(target);
      try {
        const sourceParties = countRows(sqlite, 'core_parties');
        const restoredParties = countRows(reopened, 'core_parties');
        ensure(restoredParties === sourceParties, `parties ${restoredParties} != ${sourceParties}`);
        const sourceOrders = countRows(sqlite, 'sales_orders');
        ensure(countRows(reopened, 'sales_orders') === sourceOrders, 'restored order count differs');
        const sourceMessages = countRows(sqlite, 'bot_messages');
        ensure(countRows(reopened, 'bot_messages') === sourceMessages, 'restored message count differs');
      } finally {
        reopened.close();
      }
    });

    const summary = {
      ok: true,
      database: dbPath,
      filesDir,
      backup: backupFile,
      backupSha256: backupSha,
      kept: keep,
      steps,
      rows: {
        core_businesses: countRows(sqlite, 'core_businesses'),
        core_users: countRows(sqlite, 'core_users'),
        core_products: countRows(sqlite, 'core_products'),
        core_parties: countRows(sqlite, 'core_parties'),
        wh_stock_levels: countRows(sqlite, 'wh_stock_levels'),
        wh_stock_movements: countRows(sqlite, 'wh_stock_movements'),
        wh_reservations: countRows(sqlite, 'wh_reservations'),
        core_alert_state: countRows(sqlite, 'core_alert_state'),
        sales_orders: countRows(sqlite, 'sales_orders'),
        sales_order_items: countRows(sqlite, 'sales_order_items'),
        sales_payments: countRows(sqlite, 'sales_payments'),
        sales_invoices: countRows(sqlite, 'sales_invoices'),
        crm_profiles: countRows(sqlite, 'crm_profiles'),
        crm_interactions: countRows(sqlite, 'crm_interactions'),
        bot_conversations: countRows(sqlite, 'bot_conversations'),
        bot_messages: countRows(sqlite, 'bot_messages'),
        core_audit_logs: countRows(sqlite, 'core_audit_logs'),
      },
    };
    console.log(`PILOT ALL ${STEP_COUNT} STEPS ok`);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    sqlite.close();
    if (!keep) rmSync(runDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`PILOT FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
