import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { addonGate } from '@/core/license/guard';
import { hasAddon, setLicenseState } from '@/core/license/license';
import type { NotificationPort } from '@/core/ports/notification';
import { fail, ok, type PortResult } from '@/core/ports/result';
import type { SocialAdapter } from '@/core/social/publish';
import { approvePost, submitForReview } from '@/modules/content/approval';
import { createPost, postById } from '@/modules/content/posts';
import { MAX_PUBLISH_ATTEMPTS, publishAttempts, publishPost } from '@/modules/content/publish';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CONTENT_DIR = join(import.meta.dirname, '../../drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');

function license(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-test',
      modules: ['content'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function fixture(addons: string[] = ['CT-05']) {
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
    addons,
  });
}

function approved(sqlite: ReturnType<typeof fixture>['sqlite']): string {
  const created = createPost(sqlite, { caption: 'Promo akhir tahun', platform: 'instagram', actorUserId: 'owner-1' }, TS);
  assert.equal(created.ok, true, created.ok ? '' : created.message);
  const postId = created.ok ? created.data.post.id : '';
  assert.equal(submitForReview(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  assert.equal(approvePost(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  return postId;
}

function adapter(outcomes: Array<'ok' | 'fail'>): SocialAdapter & { calls: number } {
  let index = 0;
  const value = {
    calls: 0,
    publish(): PortResult<{ providerPostId: string; publicUrl: string }> {
      const outcome = outcomes[index] ?? outcomes[outcomes.length - 1] ?? 'ok';
      index += 1;
      value.calls += 1;
      if (outcome === 'fail') return fail('unavailable', 'provider is down');
      return ok({ providerPostId: `post_${value.calls}`, publicUrl: `https://social.test/p/${value.calls}` });
    },
  };
  return value;
}

function notifications(): NotificationPort & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    alert(input) {
      sent.push(`${input.condition}:${input.conditionKey}`);
      return ok({ sent: true });
    },
  };
}

function tables(sqlite: ReturnType<typeof fixture>['sqlite']): string[] {
  return (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  ).map((row) => row.name);
}

test('off: no publish table, no attempt column, and publishing refuses', () => {
  license([]);
  const { sqlite, cleanup } = fixture([]);
  try {
    assert.equal(tables(sqlite).includes('cnt_publish_attempts'), false);
    assert.equal(hasAddon('CT-05'), false);
    assert.equal(addonGate(hasAddon('CT-05')).ok, false);
    const postId = approved(sqlite);
    const result = publishPost(sqlite, { adapter: adapter(['ok']) }, { postId, actorUserId: 'owner-1' }, TS);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
    assert.equal(postById(sqlite, postId)?.status, 'approved');
  } finally {
    cleanup();
  }
});

test('only an approved post publishes', () => {
  license(['CT-05']);
  const { sqlite, cleanup } = fixture();
  try {
    const created = createPost(sqlite, { caption: 'Draft', platform: 'telegram', actorUserId: 'owner-1' }, TS);
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const refused = publishPost(
      sqlite,
      { adapter: adapter(['ok']) },
      { postId: created.data.post.id, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.message ?? '', /approved/);
  } finally {
    cleanup();
  }
});

test('a successful publish stores the provider id and a replay is idempotent', () => {
  license(['CT-05']);
  const { sqlite, cleanup } = fixture();
  try {
    const postId = approved(sqlite);
    const fake = adapter(['ok']);
    const first = publishPost(sqlite, { adapter: fake }, { postId, actorUserId: 'owner-1' }, TS);
    assert.equal(first.ok, true, first.ok ? '' : first.message);
    if (!first.ok) return;
    assert.equal(first.data.published, true);
    assert.equal(first.data.providerPostId, 'post_1');
    const stored = postById(sqlite, postId);
    assert.equal(stored?.status, 'published');
    assert.equal(stored?.provider_post_id, 'post_1');
    assert.match(stored?.public_url ?? '', /^https:\/\/social\.test\//);
    assert.equal(stored?.publish_attempts, 1);

    const second = publishPost(sqlite, { adapter: fake }, { postId, actorUserId: 'owner-1' }, TS);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.data.published, false);
    assert.equal(second.data.providerPostId, 'post_1');
    assert.equal(fake.calls, 1);
    assert.equal(publishAttempts(sqlite, postId), 1);
  } finally {
    cleanup();
  }
});

test('three failed attempts mark the post dead and alert once', () => {
  license(['CT-05']);
  const { sqlite, cleanup } = fixture();
  try {
    const postId = approved(sqlite);
    const fake = adapter(['fail']);
    const notices = notifications();

    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
      const result = publishPost(
        sqlite,
        { adapter: fake, notifications: notices },
        { postId, actorUserId: 'owner-1' },
        TS,
      );
      assert.equal(result.ok, true, result.ok ? '' : result.message);
      if (!result.ok) return;
      assert.equal(result.data.attempts, attempt);
      assert.equal(result.data.failed, true);
      assert.equal(postById(sqlite, postId)?.publish_attempts, attempt);
      assert.equal(postById(sqlite, postId)?.status, attempt < MAX_PUBLISH_ATTEMPTS ? 'approved' : 'failed');
    }
    assert.equal(fake.calls, 3);
    assert.equal(publishAttempts(sqlite, postId), 3);
    assert.deepEqual(notices.sent, [`post_failed:${postId}`]);

    const fourth = publishPost(sqlite, { adapter: fake, notifications: notices }, { postId, actorUserId: 'owner-1' }, TS);
    assert.equal(fourth.ok, false);
    if (!fourth.ok) assert.match(fourth.message ?? '', /approved|exhausted/);
    assert.equal(fake.calls, 3);
  } finally {
    cleanup();
  }
});
