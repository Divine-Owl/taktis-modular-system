import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createParty } from '@/core/parties/parties';
import { setLicenseState } from '@/core/license/license';
import { createPaymentPort, signCallback } from '@/core/payments/gateway';
import { getOrder } from '@/modules/sales/orders';
import { createGatewayCharge, handleGatewayCallback, listCharges } from '@/modules/sales/gateway';
import { listPayments, recordPayment } from '@/modules/sales/payments';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const SALES_DIR = join(import.meta.dirname, '../../drizzle/sales');
const TS = new Date('2026-12-10T00:00:00.000Z');
const SECRET = 'tok_test_secret';
const ORDER_ID = 'o-1';

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['warehouse', 'sales'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['SL-07']) {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'sales', dir: SALES_DIR },
    ],
    addons,
  });
  const party = createParty(handle.sqlite, { name: 'Budi', phone: '081200000300', type: 'customer' }, TS).party;
  handle.sqlite
    .prepare(
      `INSERT INTO sales_orders
        (id, number, party_id, status, subtotal_idr, total_idr, net_profit_idr, created_by, created_at, updated_at, confirmed_at)
       VALUES (?, 'SO-0001', ?, 'confirmed', 100000, 100000, 0, 'owner-1', ?, ?, ?)`,
    )
    .run(ORDER_ID, party.id, TS.toISOString(), TS.toISOString(), TS.toISOString());
  return { ...handle, party };
}

function callbackBody(chargeId: string, amountIdr = 100000, paid = true): string {
  return JSON.stringify({ chargeId, orderId: ORDER_ID, paid, amountIdr });
}

function signed(body: string, secret = SECRET): Record<string, string> {
  return { 'x-gateway-signature': signCallback(body, secret) };
}

function tables(sqlite: ReturnType<typeof fixture>['sqlite']): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  ).map((row) => row.name);
}

test('off: no gateway table, the charge refuses, and a manual payment still works', () => {
  license([]);
  const { sqlite, cleanup } = fixture([]);
  try {
    assert.equal(tables(sqlite).includes('sales_gateway_charges'), false);
    const port = createPaymentPort({ secret: SECRET });
    const refused = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.reason, 'unavailable');

    const manual = recordPayment(
      sqlite,
      {},
      { orderId: ORDER_ID, method: 'transfer', amountIdr: 100000, recordedBy: 'owner-1' },
      TS,
    );
    assert.equal(manual.ok, true, manual.ok ? '' : manual.message);
    assert.equal(listPayments(sqlite, ORDER_ID).length, 1);
  } finally {
    cleanup();
  }
});

test('on: the charge amount must equal the order and the row carries a provider id', () => {
  license(['SL-07']);
  const { sqlite, cleanup } = fixture();
  try {
    const port = createPaymentPort({ secret: SECRET, baseUrl: 'https://pay.test/checkout' });
    const wrong = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 99000, idempotencyKey: 'chg-x' }, TS);
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.match(wrong.message ?? '', /total/);

    const result = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.created, true);
    assert.equal(result.data.charge.status, 'pending');
    assert.equal(result.data.charge.amount_idr, 100000);
    assert.match(result.data.charge.provider_charge_id, /^ch_/);
    assert.match(result.data.charge.redirect_url, /^https:\/\/pay\.test\/checkout\//);
    assert.equal(listCharges(sqlite, ORDER_ID).length, 1);

    const again = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(again.ok, true);
    if (again.ok) assert.equal(again.data.created, false);
    assert.equal(listCharges(sqlite, ORDER_ID).length, 1);
  } finally {
    cleanup();
  }
});

test('a bad signature is rejected before anything is written', async () => {
  license(['SL-07']);
  const { sqlite, cleanup } = fixture();
  try {
    const port = createPaymentPort({ secret: SECRET });
    const charge = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(charge.ok, true);
    if (!charge.ok) return;

    const body = callbackBody(charge.data.charge.provider_charge_id);
    const refused = await handleGatewayCallback(sqlite, port, { headers: signed(body, 'wrong'), rawBody: body }, TS);
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.reason, 'conflict');

    const missing = await handleGatewayCallback(sqlite, port, { headers: {}, rawBody: body }, TS);
    assert.equal(missing.ok, false);

    assert.equal(listPayments(sqlite, ORDER_ID).length, 0);
    assert.equal(listCharges(sqlite, ORDER_ID)[0].status, 'pending');
  } finally {
    cleanup();
  }
});

test('a duplicate callback reconciles the payment once and moves the order to paid', async () => {
  license(['SL-07']);
  const { sqlite, cleanup } = fixture();
  try {
    const port = createPaymentPort({ secret: SECRET });
    const charge = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(charge.ok, true);
    if (!charge.ok) return;
    const providerId = charge.data.charge.provider_charge_id;
    const body = callbackBody(providerId);

    const first = await handleGatewayCallback(sqlite, port, { headers: signed(body), rawBody: body }, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.reconciled, true);
    assert.equal(first.data.charge.status, 'paid');
    assert.equal(getOrder(sqlite, ORDER_ID)?.status, 'paid');

    const second = await handleGatewayCallback(sqlite, port, { headers: signed(body), rawBody: body }, TS);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.reconciled, false);
    assert.equal(second.data.paymentId, first.data.paymentId);

    const payments = listPayments(sqlite, ORDER_ID);
    assert.equal(payments.length, 1);
    assert.equal(payments[0].method, 'gateway');
    assert.equal(payments[0].gateway_ref, providerId);
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM core_audit_logs WHERE action = ?').get('sales.payment.recorded') as { n: number }).n,
      1,
    );
  } finally {
    cleanup();
  }
});

test('a valid signature with a mismatched amount or unknown charge is refused', async () => {
  license(['SL-07']);
  const { sqlite, cleanup } = fixture();
  try {
    const port = createPaymentPort({ secret: SECRET });
    const charge = createGatewayCharge(sqlite, port, { orderId: ORDER_ID, amountIdr: 100000, idempotencyKey: 'chg-1' }, TS);
    assert.equal(charge.ok, true);
    if (!charge.ok) return;
    const providerId = charge.data.charge.provider_charge_id;

    const shortBody = callbackBody(providerId, 50000);
    const short = await handleGatewayCallback(sqlite, port, { headers: signed(shortBody), rawBody: shortBody }, TS);
    assert.equal(short.ok, false);
    if (!short.ok) assert.match(short.message ?? '', /amount/);

    const unknownBody = callbackBody('ch_missing');
    const unknown = await handleGatewayCallback(sqlite, port, { headers: signed(unknownBody), rawBody: unknownBody }, TS);
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.match(unknown.message ?? '', /not found/);

    assert.equal(listPayments(sqlite, ORDER_ID).length, 0);
  } finally {
    cleanup();
  }
});
