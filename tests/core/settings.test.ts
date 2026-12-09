import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Database from 'better-sqlite3';
import { EmptyState } from '@/components/ui/EmptyState';
import { ensureSettings, getSettings, updateSettings } from '@/core/settings/settings';
import { visibleNav } from '@/core/settings/nav';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

test('settings are one row and persist', () => {
  const { sqlite, cleanup } = db();
  try {
    const created = ensureSettings(sqlite, new Date('2026-12-10T00:00:00.000Z'));
    assert.equal(created.name, 'Usaha Saya');
    ensureSettings(sqlite, new Date('2026-12-10T00:00:01.000Z'));
    const rows = sqlite.prepare('SELECT COUNT(*) AS n FROM core_businesses').get() as { n: number };
    assert.equal(rows.n, 1);

    updateSettings(sqlite, { name: 'Batik Sari', taxRateBp: 1100 }, new Date('2026-12-10T00:00:02.000Z'));
    const read = getSettings(sqlite);
    assert.equal(read.name, 'Batik Sari');
    assert.equal(read.tax_rate_bp, 1100);
    assert.equal(read.currency, 'IDR');
    assert.equal(read.timezone, 'Asia/Jakarta');
  } finally {
    cleanup();
  }
});

test('settings reject a tax rate above 100 percent', () => {
  const { sqlite, cleanup } = db();
  try {
    assert.throws(() => updateSettings(sqlite, { taxRateBp: 20000 }));
  } finally {
    cleanup();
  }
});

test('nav hides a module that is not installed', () => {
  const nav = visibleNav(['warehouse'], 'owner');
  assert.deepEqual(nav.map((n) => n.moduleId), ['warehouse', 'warehouse']);
  assert.equal(nav.some((n) => n.moduleId === 'sales'), false);
});

test('nav hides a link the role cannot use', () => {
  const all = visibleNav(['warehouse', 'sales'], 'owner');
  assert.equal(all.length, 3);
  const staff = visibleNav(['warehouse', 'sales'], 'staff');
  assert.equal(staff.length, 3);
  assert.equal(staff.some((n) => n.key === 'sales.price_override'), false);
});

test('empty state renders when a list is empty', () => {
  const html = renderToStaticMarkup(createElement(EmptyState, { message: 'Belum ada produk', hint: 'Tambah produk pertama.' }));
  assert.match(html, /Belum ada produk/);
  assert.match(html, /Tambah produk pertama/);
});
