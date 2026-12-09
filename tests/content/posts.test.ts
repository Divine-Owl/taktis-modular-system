import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  campaignById,
  campaignPosts,
  createCampaign,
  createPost,
  listCampaigns,
  listPosts,
  postById,
  postHashtags,
  updatePost,
} from '@/modules/content/posts';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CONTENT_DIR = join(import.meta.dirname, '../../drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
  });
  const asset = (id: string): string => {
    handle.sqlite
      .prepare(
        `INSERT INTO core_files (id, module_id, path, filename, mime_type, size, checksum, created_at)
         VALUES (?, 'content', '2026/12/x', 'foto.jpg', 'image/jpeg', 10, 'abc', ?)`,
      )
      .run(id, TS.toISOString());
    handle.sqlite
      .prepare('INSERT INTO cnt_assets (id, file_id, kind, tags, alt_text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, id, 'image', 'produk', 'Foto produk', 'owner-1', TS.toISOString());
    return id;
  };
  return { ...handle, asset };
}

test('a campaign groups posts and shows the count', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const campaign = createCampaign(
      sqlite,
      {
        name: 'Lebaran 2027',
        objective: 'Tingkatkan penjualan',
        startDate: '2027-03-01',
        endDate: '2027-04-15',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(campaign.ok, true, campaign.ok ? '' : campaign.message);
    if (!campaign.ok) return;
    assert.equal(campaign.data.campaign.status, 'planned');

    for (const caption of ['Hari pertama', 'Hari kedua']) {
      const post = createPost(
        sqlite,
        { campaignId: campaign.data.campaign.id, caption, platform: 'instagram', actorUserId: 'owner-1' },
        TS,
      );
      assert.equal(post.ok, true, post.ok ? '' : post.message);
    }
    const loose = createPost(sqlite, { caption: 'Tanpa kampanye', platform: 'telegram', actorUserId: 'owner-1' }, TS);
    assert.equal(loose.ok, true);

    assert.equal(campaignPosts(sqlite, campaign.data.campaign.id).length, 2);
    const summary = listCampaigns(sqlite).find((row) => row.id === campaign.data.campaign.id);
    assert.equal(summary?.postCount, 2);
    assert.equal(summary?.name, 'Lebaran 2027');
    assert.equal(campaignById(sqlite, 'nope'), null);
    assert.equal(listPosts(sqlite).length, 3);
  } finally {
    cleanup();
  }
});

test('a post requires a caption and a known platform', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const cases: Array<[string, Parameters<typeof createPost>[1]]> = [
      ['blank caption', { caption: '   ', platform: 'instagram', actorUserId: 'owner-1' }],
      ['empty caption', { caption: '', platform: 'instagram', actorUserId: 'owner-1' }],
      ['unknown platform', { caption: 'Halo', platform: 'myspace', actorUserId: 'owner-1' }],
      ['unknown campaign', { caption: 'Halo', platform: 'tiktok', campaignId: 'nope', actorUserId: 'owner-1' }],
      ['unknown asset', { caption: 'Halo', platform: 'telegram', assetId: 'nope', actorUserId: 'owner-1' }],
    ];
    for (const [label, input] of cases) {
      const result = createPost(sqlite, input, TS);
      assert.equal(result.ok, false, label);
      if (!result.ok) assert.equal(result.reason, 'conflict', label);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM cnt_posts').get() as { n: number }).n, 0);

    const okPost = createPost(sqlite, { caption: 'Halo', platform: 'tiktok', actorUserId: 'owner-1' }, TS);
    assert.equal(okPost.ok, true, okPost.ok ? '' : okPost.message);
    if (!okPost.ok) return;
    assert.equal(okPost.data.post.status, 'draft');
  } finally {
    cleanup();
  }
});

test('a draft may skip the schedule and media, and hashtags are normalized', () => {
  const { sqlite, asset, cleanup } = fixture();
  try {
    const post = createPost(
      sqlite,
      {
        caption: 'Promo akhir tahun',
        platform: 'instagram',
        hashtags: ' #promo, #akhir tahun promo ',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(post.ok, true, post.ok ? '' : post.message);
    if (!post.ok) return;
    assert.equal(post.data.post.scheduled_at, null);
    assert.equal(post.data.post.asset_id, null);
    assert.deepEqual(post.data.hashtags, ['akhir', 'promo', 'tahun']);

    const media = asset('asset-1');
    const withMedia = createPost(
      sqlite,
      {
        caption: 'Dengan foto',
        platform: 'telegram',
        assetId: media,
        scheduledAt: '2026-12-20T02:00:00.000Z',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(withMedia.ok, true, withMedia.ok ? '' : withMedia.message);
    if (!withMedia.ok) return;
    assert.equal(withMedia.data.post.asset_id, media);
    assert.equal(withMedia.data.post.scheduled_at, '2026-12-20T02:00:00.000Z');
    assert.equal(withMedia.data.post.status, 'draft');
    assert.deepEqual(postHashtags(sqlite, withMedia.data.post.id), []);
  } finally {
    cleanup();
  }
});

test('one asset can feed two posts and a draft can be edited', () => {
  const { sqlite, asset, cleanup } = fixture();
  try {
    const media = asset('asset-1');
    const first = createPost(
      sqlite,
      { caption: 'Post satu', platform: 'instagram', assetId: media, actorUserId: 'owner-1' },
      TS,
    );
    const second = createPost(
      sqlite,
      { caption: 'Post dua', platform: 'tiktok', assetId: media, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.data.post.asset_id, second.data.post.asset_id);

    const edited = updatePost(
      sqlite,
      {
        postId: first.data.post.id,
        caption: 'Post satu revisi',
        hashtags: ['promo', 'baru'],
        actorUserId: 'owner-1',
      },
      new Date('2026-12-11T00:00:00.000Z'),
    );
    assert.equal(edited.ok, true, edited.ok ? '' : edited.message);
    if (!edited.ok) return;
    assert.equal(edited.data.post.caption, 'Post satu revisi');
    assert.deepEqual(edited.data.hashtags, ['baru', 'promo']);
    assert.equal(edited.data.post.updated_at, '2026-12-11T00:00:00.000Z');

    sqlite.prepare("UPDATE cnt_posts SET status = 'scheduled' WHERE id = ?").run(first.data.post.id);
    const blocked = updatePost(sqlite, { postId: first.data.post.id, caption: 'x', actorUserId: 'owner-1' }, TS);
    assert.equal(blocked.ok, false);
    assert.equal(postById(sqlite, first.data.post.id)?.caption, 'Post satu revisi');
  } finally {
    cleanup();
  }
});
