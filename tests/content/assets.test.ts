import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFilePort } from '@/core/files/files';
import { assetById, assetTags, assetUsage, deleteAsset, ingestAsset, listAssets } from '@/modules/content/assets';
import { createPost } from '@/modules/content/posts';
import { createTestDb, tempDir } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CONTENT_DIR = join(import.meta.dirname, '../../drizzle/content');
const TS = new Date('2026-12-10T00:00:00.000Z');
const bytes = new Uint8Array([1, 2, 3, 4]);

function fixture() {
  const work = tempDir('taktis-content-assets-');
  const previous = process.env.FILES_DIR;
  process.env.FILES_DIR = join(work, 'files');
  const handle = createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'content', dir: CONTENT_DIR },
    ],
  });
  const cleanup = () => {
    handle.cleanup();
    if (previous === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = previous;
    rmSync(work, { recursive: true, force: true });
  };
  return { ...handle, cleanup, files: createFilePort(handle.sqlite) };
}

test('an image is stored through FilePort with tags and alt text', () => {
  const { sqlite, files, cleanup } = fixture();
  try {
    const result = ingestAsset(
      sqlite,
      files,
      {
        filename: 'produk.png',
        mimeType: 'image/png',
        bytes,
        tags: ['Produk', '#Baru', 'produk'],
        altText: 'Kursi kayu',
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(result.ok, true, result.ok ? '' : result.message);
    if (!result.ok) return;
    assert.equal(result.data.asset.kind, 'image');
    assert.equal(result.data.asset.alt_text, 'Kursi kayu');
    assert.deepEqual(assetTags(result.data.asset), ['produk', 'baru']);
    assert.equal(
      (sqlite.prepare('SELECT COUNT(*) AS n FROM core_files WHERE module_id = ?').get('content') as { n: number }).n,
      1,
    );

    const listed = listAssets(sqlite, { kind: 'image', tag: 'baru' });
    assert.deepEqual(
      listed.map((asset) => asset.id),
      [result.data.asset.id],
    );
    assert.equal(listAssets(sqlite, { kind: 'video' }).length, 0);
  } finally {
    cleanup();
  }
});

test('a video is accepted and an unsupported type is rejected', () => {
  const { sqlite, files, cleanup } = fixture();
  try {
    const video = ingestAsset(
      sqlite,
      files,
      { filename: 'reel.mp4', mimeType: 'video/mp4', bytes, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(video.ok, true, video.ok ? '' : video.message);
    if (video.ok) assert.equal(video.data.asset.kind, 'video');

    const zip = ingestAsset(
      sqlite,
      files,
      { filename: 'arsip.zip', mimeType: 'application/zip', bytes, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(zip.ok, false);
    if (!zip.ok) assert.match(zip.message ?? '', /unsupported asset type/);

    const blank = ingestAsset(
      sqlite,
      files,
      { filename: '  ', mimeType: 'image/png', bytes, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(blank.ok, false);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM cnt_assets').get() as { n: number }).n, 1);
  } finally {
    cleanup();
  }
});

test('the Core size limit rejects an oversize upload before any asset row', () => {
  const { sqlite, files, cleanup } = fixture();
  try {
    const oversize = new Uint8Array(10 * 1024 * 1024 + 1);
    const result = ingestAsset(
      sqlite,
      files,
      { filename: 'besar.png', mimeType: 'image/png', bytes: oversize, actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'conflict');
      assert.match(result.message ?? '', /exceeds/);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM cnt_assets').get() as { n: number }).n, 0);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM core_files').get() as { n: number }).n, 0);
  } finally {
    cleanup();
  }
});

test('one asset serves two posts and stays undeletable while used', () => {
  const { sqlite, files, cleanup } = fixture();
  try {
    const uploaded = ingestAsset(
      sqlite,
      files,
      { filename: 'produk.webp', mimeType: 'image/webp', bytes, tags: 'produk', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(uploaded.ok, true);
    if (!uploaded.ok) return;
    const assetId = uploaded.data.asset.id;

    for (const caption of ['Post satu', 'Post dua']) {
      const post = createPost(
        sqlite,
        { caption, platform: 'instagram', assetId, actorUserId: 'owner-1' },
        TS,
      );
      assert.equal(post.ok, true, post.ok ? '' : post.message);
    }
    assert.equal(assetUsage(sqlite, assetId), 2);

    const blocked = deleteAsset(sqlite, { assetId, actorUserId: 'owner-1' }, TS);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.match(blocked.message ?? '', /used by 2 post/);
    assert.ok(assetById(sqlite, assetId));

    sqlite.prepare('DELETE FROM cnt_post_hashtags').run();
    sqlite.prepare('DELETE FROM cnt_posts').run();
    const removed = deleteAsset(sqlite, { assetId, actorUserId: 'owner-1' }, TS);
    assert.equal(removed.ok, true);
    assert.equal(assetById(sqlite, assetId), null);
  } finally {
    cleanup();
  }
});
