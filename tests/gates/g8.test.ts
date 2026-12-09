import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { currentLicense, hasAddon, resetLicenseState, setLicenseState } from '@/core/license/license';
import { createTestDb } from '../helpers/db';

const ROOT = join(import.meta.dirname, '../..');
const CORE_DIR = join(ROOT, 'drizzle/core');
const CRM_DIR = join(ROOT, 'drizzle/crm');
const CHATBOT_DIR = join(ROOT, 'drizzle/chatbot');
const CONTENT_DIR = join(ROOT, 'drizzle/content');
const PRODUCTION_DIR = join(ROOT, 'drizzle/production');
const SALES_DIR = join(ROOT, 'drizzle/sales');

const ALL_ADDONS = [
  'CR-14',
  'CR-20',
  'PR-06',
  'SL-07',
  'SL-09',
  'SL-11',
  'CT-05',
  'CT-06',
  'CT-08',
  'CM-10',
  'CB-09',
] as const;

const LATER_IDS = ['WH-12', 'PR-09', 'PR-10', 'PR-11', 'SL-13', 'CT-09', 'CT-11', 'CT-12', 'CB-10'];

type Marker =
  | { kind: 'table'; name: string }
  | { kind: 'column'; table: string; name: string };

interface AddonMigration {
  addon: string;
  module: string;
  dir: string;
  file: string;
  marker: Marker;
}

const ADDON_MIGRATIONS: AddonMigration[] = [
  { addon: 'CR-14', module: 'core', dir: CORE_DIR, file: '0002_ai_usage.sql', marker: { kind: 'table', name: 'core_ai_usage' } },
  { addon: 'CR-20', module: 'core', dir: CORE_DIR, file: '0003_export_runs.sql', marker: { kind: 'table', name: 'core_export_runs' } },
  { addon: 'PR-06', module: 'production', dir: PRODUCTION_DIR, file: '0003_costing.sql', marker: { kind: 'column', table: 'prod_batches', name: 'cost_idr' } },
  { addon: 'SL-07', module: 'sales', dir: SALES_DIR, file: '0004_gateway.sql', marker: { kind: 'table', name: 'sales_gateway_charges' } },
  { addon: 'SL-09', module: 'sales', dir: SALES_DIR, file: '0003_returns.sql', marker: { kind: 'table', name: 'sales_return_items' } },
  { addon: 'SL-11', module: 'sales', dir: SALES_DIR, file: '0005_marketplace.sql', marker: { kind: 'table', name: 'sales_marketplace_orders' } },
  { addon: 'CT-05', module: 'content', dir: CONTENT_DIR, file: '0002_publish.sql', marker: { kind: 'table', name: 'cnt_publish_attempts' } },
  { addon: 'CM-10', module: 'crm', dir: CRM_DIR, file: '0002_broadcast.sql', marker: { kind: 'table', name: 'crm_broadcasts' } },
  { addon: 'CB-09', module: 'chatbot', dir: CHATBOT_DIR, file: '0003_llm.sql', marker: { kind: 'table', name: 'bot_llm_runs' } },
];

function addonLicense(addons: string[]): void {
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-g8',
      modules: ['core', 'warehouse', 'production', 'sales', 'content', 'crm', 'chatbot'],
      addons,
      coreRange: '^0.1',
      issuedAt: '2026-12-10T00:00:00.000Z',
      expiresAt: null,
    },
    source: 'test',
  });
}

function markerPresent(sqlite: ReturnType<typeof createTestDb>['sqlite'], marker: Marker): boolean {
  if (marker.kind === 'table') {
    const row = sqlite
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(marker.name) as { n: number };
    return row.n === 1;
  }
  const columns = sqlite.prepare(`PRAGMA table_info(${marker.table})`).all() as Array<{ name: string }>;
  return columns.some((column) => column.name === marker.name);
}

function appliedAddons(sqlite: ReturnType<typeof createTestDb>['sqlite']): string[] {
  const rows = sqlite
    .prepare('SELECT name FROM schema_migrations WHERE addon IS NOT NULL ORDER BY module, version')
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      sourceFiles(join(dir, entry.name), acc);
    } else if (/\.(ts|tsx|sql)$/.test(entry.name)) {
      acc.push(join(dir, entry.name));
    }
  }
  return acc;
}

test('every add-on is off by default and a license without add-ons enables none', () => {
  resetLicenseState();
  assert.equal(currentLicense().valid, false);
  for (const addon of ALL_ADDONS) assert.equal(hasAddon(addon), false, `${addon} must be off by default`);

  addonLicense([]);
  for (const addon of ALL_ADDONS) assert.equal(hasAddon(addon), false, `${addon} must stay off without its id`);

  addonLicense([...ALL_ADDONS]);
  for (const addon of ALL_ADDONS) assert.equal(hasAddon(addon), true, `${addon} must turn on when licensed`);
  resetLicenseState();
});

test('each add-on migration carries its id and applies only itself', () => {
  assert.equal(ADDON_MIGRATIONS.length, 9);
  for (const entry of ADDON_MIGRATIONS) {
    const sql = readFileSync(join(entry.dir, entry.file), 'utf8');
    assert.match(sql, new RegExp(`^-- addon: ${entry.addon}$`, 'm'), `${entry.file} must carry the addon header`);

    const { sqlite, cleanup } = createTestDb({
      roots: [
        { module: 'core', dir: CORE_DIR },
        { module: entry.module, dir: entry.dir },
      ],
      addons: [entry.addon],
    });
    try {
      assert.deepEqual(appliedAddons(sqlite), [entry.file], `${entry.addon} must apply only its migration`);
      assert.equal(markerPresent(sqlite, entry.marker), true, `${entry.addon} must create its own schema`);
      for (const other of ADDON_MIGRATIONS) {
        if (other.module !== entry.module || other.addon === entry.addon) continue;
        assert.equal(markerPresent(sqlite, other.marker), false, `${entry.addon} must not apply ${other.addon}`);
      }
    } finally {
      cleanup();
    }
  }
});

test('off applies no add-on migration anywhere', () => {
  const modules: Array<{ module: string; dir: string }> = [
    { module: 'core', dir: CORE_DIR },
    { module: 'crm', dir: CRM_DIR },
    { module: 'chatbot', dir: CHATBOT_DIR },
    { module: 'content', dir: CONTENT_DIR },
    { module: 'production', dir: PRODUCTION_DIR },
    { module: 'sales', dir: SALES_DIR },
  ];
  const { sqlite, cleanup } = createTestDb({
    roots: modules.map((entry) => ({ module: entry.module, dir: entry.dir })),
  });
  try {
    assert.deepEqual(appliedAddons(sqlite), []);
    for (const entry of ADDON_MIGRATIONS) {
      assert.equal(markerPresent(sqlite, entry.marker), false, `${entry.addon} schema must be absent`);
    }
  } finally {
    cleanup();
  }
});

test('licensing an add-on does not enable a LATER feature', () => {
  addonLicense([...ALL_ADDONS]);
  try {
    const files = [...sourceFiles(join(ROOT, 'src')), ...sourceFiles(join(ROOT, 'drizzle'))];
    for (const id of LATER_IDS) {
      const hits = files.filter((file) => readFileSync(file, 'utf8').includes(id));
      assert.deepEqual(hits, [], `${id} is a LATER feature and must not appear in shipped code`);
    }
    assert.equal(hasAddon('CT-11'), false);
    assert.equal(hasAddon('SL-13'), false);
  } finally {
    resetLicenseState();
  }
});
