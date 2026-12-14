import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { GET as healthRoute } from '@/app/api/health/route';
import { resetDatabase, setDatabase } from '@/core/db/runtime';
import { dashboardCards } from '@/core/dashboard/cards';
import { healthReport } from '@/core/dashboard/health';
import { setReadOnly } from '@/core/license/guard';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getOrCreateInstallId } from '@/core/license/install-id';
import { resetLicenseState, setLicenseState, signLicense, verifyLicense } from '@/core/license/license';
import type { ModuleManifest } from '@/core/manifest/types';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function license() {
  return signLicense(
    {
      licenseId: 'lic-health',
      modules: ['warehouse', 'sales'],
      addons: [],
      coreRange: '^0.1',
      issuedAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2027-12-01T00:00:00.000Z',
    },
    PRIVATE_PEM,
  );
}

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function install(sqlite: ReturnType<typeof db>['sqlite'], moduleId: string) {
  sqlite
    .prepare(
      'INSERT INTO core_module_installs (module_id, version, schema_version, license_id, core_version, installed_at, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
    )
    .run(moduleId, '0.1.0', 1, 'lic-health', '^0.1', TS.toISOString());
}

test('health reports db, migrations, modules, license, worker, and integrations', () => {
  const { sqlite, cleanup } = db();
  try {
    install(sqlite, 'warehouse');
    sqlite
      .prepare("INSERT INTO core_worker_heartbeat (id, last_seen_at) VALUES ('worker', ?)")
      .run('2026-12-09T23:59:00.000Z');
    sqlite
      .prepare(
        "INSERT INTO core_integrations (id, provider, status, last_check_at, updated_at) VALUES ('i1', 'whatsapp', 'ok', ?, ?)",
      )
      .run(TS.toISOString(), TS.toISOString());
    setLicenseState(verifyLicense(license(), { publicKey: PUBLIC_PEM, now: TS }));

    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'ok');
    assert.equal(report.version, '0.1.0');
    assert.deepEqual(report.db, { ok: true });
    assert.deepEqual(report.migrations, [{ module: 'core', version: 9 }]);
    assert.deepEqual(report.installedModules, ['warehouse']);
    assert.deepEqual(report.license, { valid: true, reason: 'ok', readOnly: false });
    assert.deepEqual(report.schema, { readOnly: false, reason: null });
    assert.equal(report.worker.lastSeenAt, '2026-12-09T23:59:00.000Z');
    assert.equal(report.worker.ageSeconds, 60);
    assert.deepEqual(report.integrations, [{ provider: 'whatsapp', status: 'ok', lastCheckAt: TS.toISOString() }]);
  } finally {
    resetLicenseState();
    cleanup();
  }
});

test('a missing license is reported without failing health', () => {
  const { sqlite, cleanup } = db();
  try {
    resetLicenseState();
    process.env.LICENSE_PATH = join(sqlite.name, '..', 'absent-license.json');
    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'degraded');
    assert.deepEqual(report.license, { valid: false, reason: 'missing', readOnly: true });
    assert.equal(report.schema.readOnly, false);
  } finally {
    delete process.env.LICENSE_PATH;
    resetLicenseState();
    cleanup();
  }
});

test('an integration down degrades health but keeps it 200 and ok', async () => {
  const { sqlite, cleanup } = db();
  try {
    resetLicenseState();
    process.env.LICENSE_PATH = join(sqlite.name, '..', 'absent-license.json');
    sqlite
      .prepare(
        "INSERT INTO core_integrations (id, provider, status, last_check_at, updated_at) VALUES ('i1', 'whatsapp', 'degraded', ?, ?)",
      )
      .run(TS.toISOString(), TS.toISOString());
    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'degraded');

    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = sqlite.name;
    setDatabase(sqlite, sqlite.name);
    const response = await healthRoute();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; integrations: Array<{ provider: string }> };
    assert.equal(body.ok, true);
    assert.equal(body.integrations[0].provider, 'whatsapp');
  } finally {
    resetDatabase();
    delete process.env.LICENSE_PATH;
    resetLicenseState();
    cleanup();
  }
});

test('a schema failure degrades health and names the reason', () => {
  const { sqlite, cleanup } = db();
  try {
    resetLicenseState();
    process.env.LICENSE_PATH = join(sqlite.name, '..', 'absent-license.json');
    setReadOnly('migration 0002 failed');
    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'degraded');
    assert.deepEqual(report.schema, { readOnly: true, reason: 'migration 0002 failed' });
  } finally {
    setReadOnly(null);
    delete process.env.LICENSE_PATH;
    resetLicenseState();
    cleanup();
  }
});

test('an unusable database is an error and the route returns 503', async () => {
  const { sqlite, cleanup } = db();
  try {
    sqlite.close();
    const report = healthReport(sqlite, TS);
    assert.equal(report.ok, false);
    assert.equal(report.status, 'error');
    assert.equal(report.db.ok, false);

    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = sqlite.name;
    setDatabase(sqlite, sqlite.name);
    const response = await healthRoute();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    assert.equal(response.status, 503);
  } finally {
    resetDatabase();
    cleanup();
  }
});

function manifest(id: ModuleManifest['id'], dashboard: ModuleManifest['dashboard'], href: string): ModuleManifest {
  return {
    id,
    name: id,
    version: '0.1.0',
    schemaVersion: 1,
    builtForCore: '^0.1',
    requires: [],
    enhances: [],
    permissions: [],
    navItems: [{ key: `${id}.main`, label: id, href }],
    dashboard,
    jobs: [],
    eventsProduced: [],
    eventsConsumed: [],
    portsProvided: [],
    portsConsumed: [],
    migrations: [],
  };
}

test('the dashboard renders one manifest card per installed module and no KPI math', () => {
  const manifests = [
    manifest('warehouse', { label: 'Stok', summary: 'Ringkasan dari modul' }, '/warehouse'),
    manifest('sales', { label: 'Penjualan', summary: 'Ringkasan dari modul' }, '/sales'),
    manifest('crm', null, '/crm'),
  ];
  const cards = dashboardCards(manifests, ['warehouse', 'crm']);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0], {
    moduleId: 'warehouse',
    name: 'warehouse',
    label: 'Stok',
    summary: 'Ringkasan dari modul',
    href: '/warehouse',
  });
  assert.deepEqual(dashboardCards(manifests, []), []);
});

test('health reports install_mismatch without leaking the local installId', async () => {
  const { sqlite, cleanup } = db();
  const dataDir = mkdtempSync(join(tmpdir(), 'taktis-health-install-'));
  const previousDb = process.env.DATABASE_URL;
  const previousLicense = process.env.LICENSE_PATH;
  const previousDataDir = process.env.DATA_DIR;
  try {
    const localId = getOrCreateInstallId(sqlite, dataDir);
    const mismatchedLicense = signLicense(
      {
        licenseId: 'lic-mismatch',
        modules: ['warehouse'],
        addons: ['CR-14'],
        coreRange: '^0.1',
        issuedAt: '2026-12-01T00:00:00.000Z',
        expiresAt: '2027-12-01T00:00:00.000Z',
        installId: '99999999-9999-4999-8999-999999999999',
      },
      PRIVATE_PEM,
    );
    const licensePath = join(dataDir, 'license.json');
    writeFileSync(licensePath, JSON.stringify(mismatchedLicense));

    setLicenseState(
      verifyLicense(mismatchedLicense, {
        publicKey: PUBLIC_PEM,
        now: TS,
      }),
    );

    process.env.DATABASE_URL = sqlite.name;
    process.env.DATA_DIR = dataDir;
    process.env.LICENSE_PATH = licensePath;
    setDatabase(sqlite, sqlite.name);

    const response = await healthRoute();
    assert.equal(response.status, 200);
    const raw = await response.text();
    const body = JSON.parse(raw) as { status: string; license: { valid: boolean; reason: string } };
    assert.equal(body.status, 'degraded');
    assert.equal(body.license.valid, false);
    assert.equal(body.license.reason, 'install_mismatch');
    assert.equal(raw.includes(localId), false);
    assert.equal(raw.includes('99999999-9999-4999-8999-999999999999'), false);
  } finally {
    resetDatabase();
    resetLicenseState();
    if (previousDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDb;
    if (previousLicense === undefined) delete process.env.LICENSE_PATH;
    else process.env.LICENSE_PATH = previousLicense;
    if (previousDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
    cleanup();
  }
});
