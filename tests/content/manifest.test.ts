import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { dashboardCards } from '@/core/dashboard/cards';
import { installModule, installedModules } from '@/core/install/install';
import { SESSION_COOKIE } from '@/core/auth/sessions';
import { visibleNav } from '@/core/settings/nav';
import { approvePost, schedulePost, submitForReview } from '@/modules/content/approval';
import { contentCardSummary, manifest } from '@/modules/content/manifest';
import { createPost } from '@/modules/content/posts';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const CONTENT_DIR = join(ROOT, 'drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');
const NOW = new Date('2026-12-10T03:00:00.000Z');

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function contentDb() {
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
  });
}

function draft(sqlite: ReturnType<typeof contentDb>['sqlite'], caption = 'Draft'): string {
  const created = createPost(sqlite, { caption, platform: 'instagram', actorUserId: 'owner-1' }, TS);
  assert.equal(created.ok, true, created.ok ? '' : created.message);
  if (!created.ok) throw new Error('post fixture failed');
  return created.data.post.id;
}

function scheduled(sqlite: ReturnType<typeof contentDb>['sqlite'], at: string): string {
  const postId = draft(sqlite);
  assert.equal(submitForReview(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  assert.equal(approvePost(sqlite, { postId, actorUserId: 'owner-1' }, TS).ok, true);
  const result = schedulePost(sqlite, { postId, actorUserId: 'owner-1', scheduledAt: at }, TS);
  assert.equal(result.ok, true, result.ok ? '' : result.message);
  return postId;
}

test('the manifest declares Core as its only dependency, one nav item, the sweep, and its events', () => {
  assert.equal(manifest.id, 'content');
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.requires, [{ id: 'core', range: '^0.1' }]);
  assert.deepEqual(manifest.permissions.map((entry) => entry.key), ['content.write']);
  assert.deepEqual(manifest.navItems.map((item) => [item.key, item.href]), [['content.posts', '/content']]);
  assert.equal(manifest.navItems[0].permission, 'content.write');
  assert.equal(manifest.dashboard?.label, 'Konten');
  assert.deepEqual(manifest.jobs, [
    { kind: 'post.reminder', description: 'Pengingat post terjadwal satu jam sebelum waktunya', schedule: '*/5 * * * *' },
  ]);
  assert.deepEqual(manifest.eventsProduced, ['content.post.scheduled']);
  assert.deepEqual(manifest.eventsConsumed, []);
  assert.deepEqual(manifest.portsProvided, []);
  assert.deepEqual(manifest.portsConsumed, ['FilePort', 'NotificationPort', 'AuditPort']);
  assert.deepEqual(manifest.migrations, [{ file: '0001_init.sql' }]);
});

test('the manifest installs on Core alone and its nav follows the permission', () => {
  const { sqlite, cleanup } = db();
  try {
    const installed = installModule(sqlite, {
      manifest,
      dir: CONTENT_DIR,
      licenseId: 'lic-content',
      now: TS,
    });
    assert.equal(installed.ok, true, installed.ok ? '' : installed.error);
    assert.deepEqual(installedModules(sqlite), ['content']);
    assert.deepEqual(
      visibleNav(['content'], 'staff').map((item) => item.href),
      ['/content'],
    );
    assert.deepEqual(visibleNav([], 'owner'), []);
    assert.equal(SESSION_COOKIE, 'taktis_session');
  } finally {
    cleanup();
  }
});

test('the card counts scheduled posts in the Jakarta week and every draft', () => {
  const { sqlite, cleanup } = contentDb();
  try {
    assert.equal(contentCardSummary(sqlite, NOW), '0 terjadwal minggu ini · 0 draft');

    scheduled(sqlite, '2026-12-10T05:00:00.000Z');
    scheduled(sqlite, '2026-12-13T10:00:00.000Z');
    scheduled(sqlite, '2026-12-22T02:00:00.000Z');
    draft(sqlite);
    draft(sqlite, 'Draft kedua');

    assert.equal(contentCardSummary(sqlite, NOW), '2 terjadwal minggu ini · 2 draft');
    assert.equal(contentCardSummary(sqlite, new Date('2026-12-21T03:00:00.000Z')), '1 terjadwal minggu ini · 2 draft');

    const cards = dashboardCards([manifest], ['content'], sqlite);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].moduleId, 'content');
    assert.equal(cards[0].href, '/content');
    assert.match(cards[0].summary, /terjadwal minggu ini/);
    assert.deepEqual(dashboardCards([manifest], [], sqlite), []);
  } finally {
    cleanup();
  }
});

test('the base has no publishing route or provider call', () => {
  const routeDir = join(ROOT, 'src/app/api/content');
  assert.equal(existsSync(routeDir), false);
  const moduleFiles = readdirSync(join(ROOT, 'src/modules/content'));
  for (const file of moduleFiles) {
    const source = readFileSync(join(ROOT, 'src/modules/content', file), 'utf8');
    assert.equal(/export\s+(async\s+)?function\s+publish/i.test(source), false, `${file} exports a publishing path`);
    assert.equal(/fetch\(/.test(source), false, `${file} calls a provider`);
  }
  assert.equal(manifest.eventsProduced.includes('content.post.published'), false);
});
