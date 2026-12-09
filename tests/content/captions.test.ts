import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { aiConfigFromEnv, aiUsageCount, createAiPort } from '@/core/ai/ai';
import { saveCredentials } from '@/core/integrations/credentials';
import { setLicenseState } from '@/core/license/license';
import { captionsAvailable, generateCaptions } from '@/modules/content/captions';
import { listPosts } from '@/modules/content/posts';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CONTENT_DIR = join(import.meta.dirname, '../../drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');

const REPLY = {
  choices: [
    {
      message: {
        content: 'Kain pilihan untuk akhir tahun.\nDiskon spesial minggu ini saja.\nStok terbatas, buruan cek katalog.',
      },
    },
  ],
  usage: { prompt_tokens: 150, completion_tokens: 45 },
};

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

function fixture(addons: string[] = ['CT-08', 'CR-14']) {
  process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? 'test-session-secret';
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
    addons,
  });
}

function fakeFetch() {
  return (async () =>
    new Response(JSON.stringify(REPLY), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
}

test('off: a disabled gateway returns its typed reason and the button stays hidden', async () => {
  license(['CT-08', 'CR-14']);
  const { sqlite, cleanup } = fixture();
  try {
    const port = createAiPort(sqlite, { enabled: false }, {
      fetchImpl: (() => {
        throw new Error('network should not be called');
      }) as unknown as typeof fetch,
    });
    const result = await generateCaptions(
      sqlite,
      { ai: port },
      { brief: 'Promo kain', platform: 'instagram', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'disabled');
    assert.equal(listPosts(sqlite).length, 0);
    assert.equal(aiUsageCount(sqlite), 0);
    assert.equal(captionsAvailable(true, { enabled: false }), false);
    assert.equal(captionsAvailable(false, { enabled: true }), false);
    assert.equal(captionsAvailable(true, { enabled: true }), true);
  } finally {
    cleanup();
  }
});

test('on: three captions land as drafts, never published, and usage is logged', async () => {
  process.env.AI_ENABLED = 'true';
  license(['CT-08', 'CR-14']);
  const { sqlite, cleanup } = fixture();
  try {
    assert.equal(aiConfigFromEnv({ AI_ENABLED: 'true' }).enabled, true);
    assert.equal(aiConfigFromEnv({}).enabled, false);
    saveCredentials(sqlite, 'llm', { apiKey: 'sk-test' }, TS);
    const port = createAiPort(sqlite, { enabled: true, model: 'm1' }, { fetchImpl: fakeFetch(), now: () => TS });

    const result = await generateCaptions(
      sqlite,
      { ai: port },
      { brief: 'Promo kain akhir tahun', platform: 'instagram', actorUserId: 'owner-1', hashtags: '#promo' },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.posts.length, 3);
    assert.equal(result.data.tokensIn, 150);
    assert.equal(result.data.tokensOut, 45);

    const posts = listPosts(sqlite, { limit: 10 });
    assert.equal(posts.length, 3);
    assert.equal(posts.every((post) => post.status === 'draft'), true);
    assert.equal(posts.every((post) => post.published_at === null), true);
    assert.equal(posts.every((post) => post.platform === 'instagram'), true);
    assert.deepEqual(
      posts.map((post) => post.caption).sort(),
      [
        'Diskon spesial minggu ini saja.',
        'Kain pilihan untuk akhir tahun.',
        'Stok terbatas, buruan cek katalog.',
      ],
    );

    const publishedEvents = sqlite
      .prepare("SELECT COUNT(*) AS n FROM core_outbox WHERE event = 'content.post.published'")
      .get() as { n: number };
    assert.equal(publishedEvents.n, 0);

    assert.equal(aiUsageCount(sqlite), 1);
    const usage = sqlite.prepare('SELECT module_id FROM core_ai_usage').get() as { module_id: string };
    assert.equal(usage.module_id, 'content');
  } finally {
    delete process.env.AI_ENABLED;
    cleanup();
  }
});

test('off: without the captions add-on the generator refuses before the gateway', async () => {
  license(['CR-14']);
  const { sqlite, cleanup } = fixture(['CR-14']);
  try {
    const port = createAiPort(sqlite, { enabled: false });
    const result = await generateCaptions(
      sqlite,
      { ai: port },
      { brief: 'Promo', platform: 'tiktok', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'unavailable');
    assert.equal(listPosts(sqlite).length, 0);
  } finally {
    cleanup();
  }
});
