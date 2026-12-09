import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import {
  ABUSE_AFTER,
  BLOCK_MS,
  CAPACITY,
  consumeToken,
  isBlocked,
  rateState,
  refill,
} from '@/modules/chatbot/ratelimit';
import { registerChannel } from '@/modules/chatbot/channel';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');
const CONVERSATION = 'conv-1';

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
  const channel = registerChannel(handle.sqlite, { channel: 'whatsapp', accountRef: '1029384756' }, TS);
  assert.equal(channel.ok, true, channel.ok ? '' : channel.message);
  if (!channel.ok) throw new Error('channel registration failed');
  const ts = TS.toISOString();
  handle.sqlite
    .prepare(
      `INSERT INTO bot_conversations
        (id, channel_id, party_id, customer_handle, status, assigned_user_id, last_message_at, service_window_ends_at, created_at, updated_at)
       VALUES (?, ?, NULL, ?, 'bot', NULL, ?, NULL, ?, ?)`,
    )
    .run(CONVERSATION, channel.data.channel.id, '6281234567890', ts, ts, ts);
  return handle;
}

function drain(sqlite: ReturnType<typeof fixture>['sqlite'], now = TS): void {
  for (let index = 0; index < CAPACITY; index += 1) {
    const decision = consumeToken(sqlite, CONVERSATION, now);
    assert.equal(decision.ok, true);
    if (decision.ok) assert.equal(decision.data.allowed, true);
  }
}

test('the bucket starts full, drains, and refills with time', () => {
  const { sqlite, cleanup } = fixture();
  try {
    assert.equal(rateState(sqlite, CONVERSATION, TS).tokens, CAPACITY);
    assert.equal(refill(0, TS.toISOString(), TS), 0);
    assert.equal(refill(0, TS.toISOString(), new Date(TS.getTime() + 60_000)), CAPACITY);
    assert.equal(refill(4, TS.toISOString(), new Date(TS.getTime() + 30_000)), CAPACITY);
    assert.equal(refill(CAPACITY, TS.toISOString(), new Date(TS.getTime() + 60_000)), CAPACITY);

    drain(sqlite);
    const empty = rateState(sqlite, CONVERSATION, TS);
    assert.equal(empty.tokens, 0);
    assert.equal(empty.violations, 0);

    const refilled = consumeToken(sqlite, CONVERSATION, new Date(TS.getTime() + 60_000));
    assert.equal(refilled.ok, true);
    if (refilled.ok) {
      assert.equal(refilled.data.allowed, true);
      assert.equal(refilled.data.tokens, CAPACITY - 1);
    }
  } finally {
    cleanup();
  }
});

test('a message over the limit is refused and repeated abuse blocks', () => {
  const { sqlite, cleanup } = fixture();
  try {
    drain(sqlite);

    for (let index = 1; index < ABUSE_AFTER; index += 1) {
      const limited = consumeToken(sqlite, CONVERSATION, TS);
      assert.equal(limited.ok, true);
      if (!limited.ok) return;
      assert.equal(limited.data.allowed, false);
      assert.equal(limited.data.reason, 'limited');
      assert.equal(limited.data.violations, index);
      assert.equal(limited.data.blockedUntil, null);
    }

    const logged: string[] = [];
    const original = console.warn;
    console.warn = (line: string) => logged.push(line);
    let blocked;
    try {
      blocked = consumeToken(sqlite, CONVERSATION, TS);
    } finally {
      console.warn = original;
    }
    assert.equal(blocked.ok, true);
    if (!blocked.ok) return;
    assert.equal(blocked.data.allowed, false);
    assert.equal(blocked.data.reason, 'blocked');
    assert.equal(blocked.data.newlyBlocked, true);
    assert.equal(blocked.data.violations, ABUSE_AFTER);
    assert.equal(blocked.data.blockedUntil, new Date(TS.getTime() + BLOCK_MS).toISOString());
    assert.equal(isBlocked(sqlite, CONVERSATION, TS), true);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /blocked until/);
    assert.match(logged[0], /rate limit abuse/);

    const stillBlocked = consumeToken(sqlite, CONVERSATION, new Date(TS.getTime() + 60_000));
    assert.equal(stillBlocked.ok, true);
    if (stillBlocked.ok) {
      assert.equal(stillBlocked.data.reason, 'blocked');
      assert.equal(stillBlocked.data.newlyBlocked, false);
    }

    const after = consumeToken(sqlite, CONVERSATION, new Date(TS.getTime() + BLOCK_MS + 1));
    assert.equal(after.ok, true);
    if (after.ok) {
      assert.equal(after.data.allowed, true);
      assert.equal(after.data.violations, 0);
    }
    assert.equal(isBlocked(sqlite, CONVERSATION, new Date(TS.getTime() + BLOCK_MS + 1)), false);
  } finally {
    cleanup();
  }
});

test('a block survives a restart because the row is the state', () => {
  const handle = fixture();
  try {
    drain(handle.sqlite);
    for (let index = 0; index < ABUSE_AFTER; index += 1) {
      consumeToken(handle.sqlite, CONVERSATION, TS);
    }
    assert.equal(isBlocked(handle.sqlite, CONVERSATION, TS), true);
    handle.sqlite.close();

    const reopened = new Database(handle.file);
    try {
      reopened.pragma('foreign_keys = ON');
      assert.equal(isBlocked(reopened, CONVERSATION, TS), true);
      const decision = consumeToken(reopened, CONVERSATION, TS);
      assert.equal(decision.ok, true);
      if (decision.ok) {
        assert.equal(decision.data.allowed, false);
        assert.equal(decision.data.reason, 'blocked');
      }
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(handle.dir, { recursive: true, force: true });
  }
});

test('an unknown conversation id is refused', () => {
  const { sqlite, cleanup } = fixture();
  try {
    assert.equal(consumeToken(sqlite, '  ', TS).ok, false);
  } finally {
    cleanup();
  }
});
