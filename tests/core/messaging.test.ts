import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { PUT as putIntegration } from '@/app/api/integrations/[provider]/route';
import { createUser, login } from '@/core/auth/login';
import { SESSION_COOKIE } from '@/core/auth/sessions';
import { withTx } from '@/core/db/tx';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import {
  decryptJson,
  getCredentials,
  getMaskedCredentials,
  rotateCredentials,
  saveCredentials,
} from '@/core/integrations/credentials';
import { createMessagingPort, getMessage, recordInboundMessage } from '@/core/messaging/messaging';
import { createWhatsAppDeliver } from '@/core/messaging/whatsapp';
import { dispatchDue } from '@/core/outbox/dispatcher';
import { getOutboxRow } from '@/core/outbox/outbox';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');

interface Fixture {
  sqlite: ReturnType<typeof createTestDb>['sqlite'];
  token: string;
  cleanup: () => void;
}

function fixture(): Fixture {
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  const { sqlite } = handle;
  sqlite.prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('business', 'Toko Uji', TS.toISOString(), TS.toISOString());
  createUser(sqlite, { businessId: 'business', email: 'owner@example.com', name: 'Owner', password: 'rahasia-owner', role: 'owner' }, TS);
  const session = login(sqlite, 'owner@example.com', 'rahasia-owner', {}, new Date());
  if (!session.ok) throw new Error('login failed');

  const path = (sqlite as unknown as { name: string }).name;
  const previousDb = process.env.DATABASE_URL;
  const previousSecret = process.env.SESSION_SECRET;
  process.env.DATABASE_URL = path;
  process.env.SESSION_SECRET = 'test-session-secret';
  setDatabase(sqlite, path);

  return {
    sqlite,
    token: session.token,
    cleanup() {
      resetDatabase();
      sqlite.close();
      if (previousDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDb;
      if (previousSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previousSecret;
    },
  };
}

function db() {
  const handle = createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
  process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? 'test-session-secret';
  return handle;
}

test('credentials are encrypted at rest and never returned in clear', () => {
  const { sqlite, cleanup } = db();
  try {
    saveCredentials(sqlite, 'whatsapp', { token: 'EAAG-secret-token-1234', phoneNumberId: '123456789' }, TS);
    const row = sqlite.prepare('SELECT credentials FROM core_integrations WHERE provider = ?').get('whatsapp') as {
      credentials: string;
    };
    assert.match(row.credentials, /^v1:/);
    assert.equal(row.credentials.includes('EAAG-secret-token-1234'), false);
    assert.deepEqual(decryptJson(row.credentials), { token: 'EAAG-secret-token-1234', phoneNumberId: '123456789' });

    const masked = getMaskedCredentials(sqlite, 'whatsapp');
    assert.deepEqual(masked, { token: '****1234', phoneNumberId: '****6789' });
    assert.equal(JSON.stringify(masked).includes('secret-token'), false);
    assert.deepEqual(getCredentials(sqlite, 'whatsapp'), { token: 'EAAG-secret-token-1234', phoneNumberId: '123456789' });
  } finally {
    cleanup();
  }
});

test('rotation keeps the old credential when the new one fails its test', async () => {
  const { sqlite, cleanup } = db();
  try {
    saveCredentials(sqlite, 'whatsapp', { token: 'old-token-9999' }, TS);
    const failed = await rotateCredentials(sqlite, 'whatsapp', { token: 'new-token-1111' }, () => false, TS);
    assert.equal(failed.rotated, false);
    assert.deepEqual(getCredentials(sqlite, 'whatsapp'), { token: 'old-token-9999' });
    const row = sqlite.prepare('SELECT pending_credentials, status FROM core_integrations WHERE provider = ?').get('whatsapp') as {
      pending_credentials: string | null;
      status: string;
    };
    assert.equal(row.pending_credentials, null);
    assert.equal(row.status, 'ok');

    const passed = await rotateCredentials(sqlite, 'whatsapp', { token: 'new-token-1111' }, () => true, TS);
    assert.equal(passed.rotated, true);
    assert.deepEqual(getCredentials(sqlite, 'whatsapp'), { token: 'new-token-1111' });
  } finally {
    cleanup();
  }
});

test('sending outside the 24h window without a template is blocked', () => {
  const { sqlite, cleanup } = db();
  try {
    const port = createMessagingPort(sqlite, { now: () => TS });
    const blocked = withTx(sqlite, (tx) =>
      port.sendText({ to: '+6281200000001', body: 'Halo', idempotencyKey: 'k1' }, tx),
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.reason, 'conflict');
      assert.equal(blocked.message, 'template required');
    }

    withTx(sqlite, (tx) => recordInboundMessage(tx, { to: '+6281200000001', body: 'Halo', at: TS }));
    const allowed = withTx(sqlite, (tx) =>
      port.sendText({ to: '+6281200000001', body: 'Halo balik', idempotencyKey: 'k1' }, tx),
    );
    assert.equal(allowed.ok, true);
  } finally {
    cleanup();
  }
});

test('a template bypasses the window and an idempotency key returns one message', () => {
  const { sqlite, cleanup } = db();
  try {
    const port = createMessagingPort(sqlite, { now: () => TS });
    const first = withTx(sqlite, (tx) =>
      port.sendTemplate(
        { to: '+6281200000002', template: 'order_ready', variables: { order: 'INV/0001' }, idempotencyKey: 'same-key' },
        tx,
      ),
    );
    const second = withTx(sqlite, (tx) =>
      port.sendTemplate(
        { to: '+6281200000002', template: 'order_ready', variables: { order: 'INV/0001' }, idempotencyKey: 'same-key' },
        tx,
      ),
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (first.ok && second.ok) assert.equal(first.data.messageId, second.data.messageId);
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM core_messages').get() as { n: number };
    assert.equal(count.n, 1);
  } finally {
    cleanup();
  }
});

test('provider failure retries through the outbox and marks the message failed', async () => {
  const { sqlite, cleanup } = db();
  try {
    const port = createMessagingPort(sqlite, { now: () => TS });
    const queued = withTx(sqlite, (tx) =>
      port.sendTemplate({ to: '+6281200000003', template: 'hello', variables: {}, idempotencyKey: 'retry-1' }, tx),
    );
    assert.equal(queued.ok, true);
    if (!queued.ok) return;

    const failing = {
      send: () => {
        throw new Error('provider down');
      },
    };
    const deliver = createWhatsAppDeliver(sqlite, failing);
    let clock = TS.getTime();
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await dispatchDue(sqlite, {
        now: new Date(clock),
        deliver,
        onDeadLetter: (row, error) => {
          const messageId = (JSON.parse(row.payload) as { data: { messageId: string } }).data.messageId;
          sqlite.prepare("UPDATE core_messages SET status = 'failed', error = ? WHERE id = ?").run(error, messageId);
        },
      });
      clock += 60_000;
    }
    const message = getMessage(sqlite, queued.data.messageId);
    assert.equal(message?.status, 'failed');
    assert.equal(message?.error, 'provider down');
    const outbox = sqlite.prepare("SELECT status FROM core_outbox WHERE event = 'messaging.send'").get() as { status: string };
    assert.equal(outbox.status, 'dead');
  } finally {
    cleanup();
  }
});

test('a successful delivery stores the provider id once on a duplicate', async () => {
  const { sqlite, cleanup } = db();
  try {
    const port = createMessagingPort(sqlite, { now: () => TS });
    const queued = withTx(sqlite, (tx) =>
      port.sendTemplate({ to: '+6281200000004', template: 'hello', variables: {}, idempotencyKey: 'dup-1' }, tx),
    );
    assert.equal(queued.ok, true);
    if (!queued.ok) return;

    const deliver = createWhatsAppDeliver(sqlite, { send: () => ({ providerMessageId: 'wamid-1' }) });
    await dispatchDue(sqlite, { now: TS, deliver });
    assert.equal(getMessage(sqlite, queued.data.messageId)?.status, 'sent');

    const second = withTx(sqlite, (tx) =>
      port.sendTemplate({ to: '+6281200000004', template: 'hello', variables: {}, idempotencyKey: 'dup-2' }, tx),
    );
    if (!second.ok) throw new Error('second message should queue');
    await dispatchDue(sqlite, { now: TS, deliver });

    const rows = sqlite.prepare("SELECT COUNT(*) AS n FROM core_messages WHERE provider_message_id = 'wamid-1'").get() as {
      n: number;
    };
    assert.equal(rows.n, 1);
    assert.equal(getMessage(sqlite, second.data.messageId)?.status, 'failed');
    assert.equal(getMessage(sqlite, second.data.messageId)?.error, 'duplicate provider message id');
  } finally {
    cleanup();
  }
});

test('the integration route returns only masked credentials', async () => {
  const f = fixture();
  try {
    saveCredentials(f.sqlite, 'whatsapp', { token: 'EAAG-abcdefgh-9876' }, TS);
    const response = await putIntegration(
      new Request('http://localhost/api/integrations/whatsapp', {
        method: 'PUT',
        headers: { cookie: `${SESSION_COOKIE}=${f.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ credentials: { token: 'EAAG-new-value-4321' } }),
      }),
      { params: Promise.resolve({ provider: 'whatsapp' }) },
    );
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.equal(body.includes('EAAG-new-value-4321'), false);
    assert.match(body, /\*\*\*\*4321/);
    assert.deepEqual(getCredentials(f.sqlite, 'whatsapp'), { token: 'EAAG-new-value-4321' });
  } finally {
    f.cleanup();
  }
});
