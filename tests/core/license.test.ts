import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import type Database from 'better-sqlite3';
import { POST as uploadRoute } from '@/app/api/files/route';
import { createUser, login } from '@/core/auth/login';
import { SESSION_COOKIE } from '@/core/auth/sessions';
import { setDatabase, resetDatabase } from '@/core/db/runtime';
import {
  currentLicense,
  hasAddon,
  licensePayloadBase64,
  loadLicense,
  moduleLicensed,
  resetLicenseState,
  setLicenseState,
  signLicense,
  verifyLicense,
  type LicenseClaims,
} from '@/core/license/license';
import { addonGate, isReadOnly, setReadOnly, writeGuard } from '@/core/license/guard';
import { overrideReadOnly } from '@/core/license/override';
import { activateAddon, installModule, installedModules } from '@/core/install/install';
import { createNullAdapters } from '@/core/ports/null-adapters';
import type { ModuleManifest } from '@/core/manifest/types';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const TS = new Date('2026-12-10T00:00:00.000Z');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function claims(overrides: Partial<LicenseClaims> = {}): LicenseClaims {
  return {
    licenseId: 'lic-test-1',
    modules: ['warehouse'],
    addons: [],
    coreRange: '^0.1',
    issuedAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function db() {
  return createTestDb({ roots: [{ module: 'core', dir: CORE_DIR }] });
}

function moduleFixture(files: Record<string, string>): { dir: string; manifest: ModuleManifest } {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-module-'));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  const manifest: ModuleManifest = {
    id: 'warehouse',
    name: 'Warehouse',
    version: '0.1.0',
    schemaVersion: 2,
    builtForCore: '^0.1',
    requires: [],
    enhances: [],
    permissions: [],
    navItems: [],
    dashboard: null,
    jobs: [],
    eventsProduced: [],
    eventsConsumed: [],
    portsProvided: [],
    portsConsumed: [],
    migrations: [],
  };
  return { dir, manifest };
}

test('a valid license verifies and carries its claims', () => {
  const signed = signLicense(claims(), PRIVATE_PEM);
  const state = verifyLicense(signed, { publicKey: PUBLIC_PEM, now: TS, coreVersion: '0.1.0' });
  assert.equal(state.valid, true);
  assert.equal(state.readOnly, false);
  assert.equal(state.reason, 'ok');
  assert.deepEqual(state.claims?.modules, ['warehouse']);
});

test('a tampered signature or payload is rejected', () => {
  const signed = signLicense(claims(), PRIVATE_PEM);
  const flipped = signed.signature.slice(0, -4) + (signed.signature.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.equal(verifyLicense({ ...signed, signature: flipped }, { publicKey: PUBLIC_PEM, now: TS }).reason, 'bad_signature');

  const tampered = { ...signed, payload: licensePayloadBase64(claims({ modules: ['crm'] })) };
  assert.equal(verifyLicense(tampered, { publicKey: PUBLIC_PEM, now: TS }).reason, 'bad_signature');
});

test('an expired license boots read-only and a future one does not', () => {
  const signed = signLicense(claims({ expiresAt: '2026-12-01T00:00:00.000Z' }), PRIVATE_PEM);
  const expired = verifyLicense(signed, { publicKey: PUBLIC_PEM, now: TS });
  assert.equal(expired.valid, false);
  assert.equal(expired.readOnly, true);
  assert.equal(expired.reason, 'expired');

  const beside = verifyLicense(signed, { publicKey: PUBLIC_PEM, now: new Date('2026-11-01T00:00:00.000Z') });
  assert.equal(beside.valid, true);
});

test('an incompatible core range is rejected', () => {
  const signed = signLicense(claims({ coreRange: '^1.0.0' }), PRIVATE_PEM);
  const state = verifyLicense(signed, { publicKey: PUBLIC_PEM, now: TS, coreVersion: '0.1.0' });
  assert.equal(state.reason, 'core_incompatible');
  assert.equal(state.readOnly, true);
});

test('a missing file and malformed content boot read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-license-'));
  const missing = loadLicense(join(dir, 'nope.json'), { publicKey: PUBLIC_PEM, now: TS });
  assert.equal(missing.reason, 'missing');
  assert.equal(missing.readOnly, true);

  const broken = join(dir, 'license.json');
  writeFileSync(broken, '{not json');
  const malformed = loadLicense(broken, { publicKey: PUBLIC_PEM, now: TS });
  assert.equal(malformed.reason, 'malformed');

  const validPath = join(dir, 'good.json');
  writeFileSync(validPath, JSON.stringify(signLicense(claims(), PRIVATE_PEM)));
  const good = loadLicense(validPath, { publicKey: PUBLIC_PEM, now: TS });
  assert.equal(good.valid, true);
  assert.equal(good.claims?.licenseId, 'lic-test-1');
});

test('an expired license is a soft failure: Core writes stay open and modules stay off', () => {
  const signed = signLicense(claims(), PRIVATE_PEM);
  setLicenseState(verifyLicense(signed, { publicKey: PUBLIC_PEM, now: TS }));
  assert.equal(writeGuard().ok, true);
  assert.equal(moduleLicensed('warehouse'), true);

  const expired = verifyLicense(signLicense(claims({ expiresAt: '2020-01-01T00:00:00.000Z' }), PRIVATE_PEM), {
    publicKey: PUBLIC_PEM,
    now: TS,
  });
  setLicenseState(expired);
  assert.equal(expired.readOnly, true);
  assert.equal(writeGuard().ok, true, 'ADR-015: the license is not a technical lock');
  assert.equal(isReadOnly(), false);
  assert.equal(moduleLicensed('warehouse'), false);
  assert.equal(addonGate(moduleLicensed('warehouse')).ok, false);

  setLicenseState(verifyLicense(signed, { publicKey: PUBLIC_PEM, now: TS }));
  assert.equal(currentLicense().valid, true);
});

test('a schema failure boots read-only and blocks writes until the schema is fixed', () => {
  setLicenseState(verifyLicense(signLicense(claims(), PRIVATE_PEM), { publicKey: PUBLIC_PEM, now: TS }));
  setReadOnly('migration 0002 failed');
  try {
    const blocked = writeGuard();
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.status, 403);
      assert.equal(blocked.code, 'schema_read_only');
      assert.equal(blocked.message, 'migration 0002 failed');
    }
    assert.equal(isReadOnly(), true);
  } finally {
    setReadOnly(null);
  }
  assert.equal(writeGuard().ok, true);
});

test('only uid 0 can override read-only and the override is audited', () => {
  const { sqlite, cleanup } = db();
  try {
    setReadOnly('migration 0002 failed');
    const denied = overrideReadOnly(sqlite, { uid: 1000, reason: 'local dev' }, TS);
    assert.equal(denied.ok, false);
    assert.equal(isReadOnly(), true);

    const allowed = overrideReadOnly(sqlite, { uid: 0, reason: 'recover expired license' }, TS);
    assert.equal(allowed.ok, true);
    assert.equal(isReadOnly(), false);
    const audit = sqlite.prepare("SELECT action, actor_user_id FROM core_audit_logs WHERE action = 'license.override'").get() as {
      action: string;
      actor_user_id: string;
    };
    assert.equal(audit.action, 'license.override');
    assert.equal(audit.actor_user_id, 'uid:0');
  } finally {
    setReadOnly(null);
    cleanup();
  }
});

test('the upload route returns 403 only when the schema is read-only', async () => {
  const { sqlite, cleanup } = db();
  const previous = process.env.DATABASE_URL;
  try {
    sqlite.prepare('INSERT INTO core_businesses (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('business', 'Toko', TS.toISOString(), TS.toISOString());
    createUser(sqlite, { businessId: 'business', email: 'owner@example.com', name: 'Owner', password: 'rahasia-owner', role: 'owner' }, TS);
    const session = login(sqlite, 'owner@example.com', 'rahasia-owner', {}, new Date());
    if (!session.ok) throw new Error('login failed');
    process.env.DATABASE_URL = (sqlite as unknown as { name: string }).name;
    setDatabase(sqlite, process.env.DATABASE_URL);
    setReadOnly('migration 0002 failed');

    const form = new FormData();
    form.set('file', new File([new Uint8Array([1])], 'x.txt', { type: 'text/plain' }));
    const response = await uploadRoute(
      new Request('http://localhost/api/files', {
        method: 'POST',
        headers: { cookie: `${SESSION_COOKIE}=${session.token}` },
        body: form,
      }),
    );
    assert.equal(response.status, 403);
    const payload = (await response.json()) as { error: { code: string } };
    assert.equal(payload.error.code, 'schema_read_only');
  } finally {
    resetDatabase();
    setReadOnly(null);
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    cleanup();
  }
});

test('install applies base migrations once and records the license id', () => {
  const { sqlite, cleanup } = db();
  try {
    const fixture = moduleFixture({
      '0001_init.sql': 'CREATE TABLE wh_probe (id TEXT PRIMARY KEY);',
      '0002_addon.sql': '-- addon: CR-14\nCREATE TABLE wh_addon (id TEXT PRIMARY KEY);',
    });
    const first = installModule(sqlite, { manifest: fixture.manifest, dir: fixture.dir, licenseId: 'lic-1', now: TS });
    assert.equal(first.ok, true, first.error);
    assert.deepEqual(first.applied, ['warehouse/0001_init.sql']);
    assert.deepEqual(first.skipped, ['warehouse/0002_addon.sql']);

    const second = installModule(sqlite, { manifest: fixture.manifest, dir: fixture.dir, licenseId: 'lic-2', now: TS });
    assert.equal(second.ok, true);
    assert.deepEqual(second.applied, []);

    const row = sqlite.prepare('SELECT license_id, version FROM core_module_installs WHERE module_id = ?').get('warehouse') as {
      license_id: string;
      version: string;
    };
    assert.equal(row.license_id, 'lic-2');
    assert.equal(row.version, '0.1.0');
    assert.deepEqual(installedModules(sqlite), ['warehouse']);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
    assert.equal(tables.includes('wh_probe'), true);
    assert.equal(tables.includes('wh_addon'), false);
  } finally {
    cleanup();
  }
});

test('a failing install rolls back the schema and the install row', () => {
  const { sqlite, cleanup } = db();
  try {
    const fixture = moduleFixture({
      '0001_bad.sql': 'CREATE TABLE wh_partial (id TEXT PRIMARY KEY);\nTHIS IS NOT SQL;',
    });
    const result = installModule(sqlite, { manifest: fixture.manifest, dir: fixture.dir, licenseId: 'lic-1', now: TS });
    assert.equal(result.ok, false);
    assert.ok(result.error);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
    assert.equal(tables.includes('wh_partial'), false);
    assert.deepEqual(installedModules(sqlite), []);
  } finally {
    cleanup();
  }
});

test('an add-on applies only when licensed and its route is 404 otherwise', () => {
  const { sqlite, cleanup } = db();
  try {
    const fixture = moduleFixture({
      '0001_init.sql': 'CREATE TABLE wh_probe (id TEXT PRIMARY KEY);',
      '0002_addon.sql': '-- addon: CR-14\nCREATE TABLE wh_addon (id TEXT PRIMARY KEY);',
    });
    installModule(sqlite, { manifest: fixture.manifest, dir: fixture.dir, licenseId: 'lic-1', now: TS });
    assert.equal(addonGate(hasAddon('CR-14')).ok, false);
    const offGate = addonGate(hasAddon('CR-14'));
    if (!offGate.ok) assert.equal(offGate.status, 404);

    setLicenseState(verifyLicense(signLicense(claims({ addons: ['CR-14'] }), PRIVATE_PEM), {
      publicKey: PUBLIC_PEM,
      now: TS,
    }));
    assert.equal(hasAddon('CR-14'), true);
    assert.equal(addonGate(hasAddon('CR-14')).ok, true);

    const activated = activateAddon(sqlite, {
      moduleId: 'warehouse',
      dir: fixture.dir,
      addonId: 'CR-14',
      licenseId: 'lic-1',
      now: TS,
    });
    assert.equal(activated.ok, true, activated.error);
    assert.deepEqual(activated.applied, ['warehouse/0002_addon.sql']);
    const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    );
    assert.equal(tables.includes('wh_addon'), true);
  } finally {
    resetLicenseState();
    cleanup();
  }
});

test('the registry generator is deterministic and never hand-edited', () => {
  const root = join(import.meta.dirname, '../..');
  const run = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '' };
    delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/generate-registry.ts')], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
  };
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const firstContent = readFileSync(join(root, 'src/core/manifest/registry.generated.ts'), 'utf8') as string;
  assert.match(firstContent, /Generated by scripts\/generate-registry\.ts\. Do not edit by hand\./);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  const secondContent = readFileSync(join(root, 'src/core/manifest/registry.generated.ts'), 'utf8') as string;
  assert.equal(secondContent, firstContent);
});

test('every null adapter returns its documented reason', async () => {
  const nulls = createNullAdapters();
  const stock = await nulls.stock.getAvailability('p', 'l');
  assert.equal(stock.ok === false && stock.reason, 'unavailable');
  const location = await nulls.location.default();
  assert.equal(location.ok === false && location.reason, 'unavailable');
  const order = await nulls.order.getStatus('o');
  assert.equal(order.ok === false && order.reason, 'unavailable');
  const conversation = await nulls.conversation.listByParty('p', 10);
  assert.equal(conversation.ok === false && conversation.reason, 'unavailable');
  const charge = nulls.payment.createCharge({ orderId: 'o', amountIdr: 1, idempotencyKey: 'k' }, { id: 't', depth: 0, sqlite: null as unknown as Database.Database });
  assert.equal(charge.ok === false && charge.reason, 'manual_only');
  const ai = await nulls.ai.complete({ moduleId: 'crm', prompt: 'x' });
  assert.equal(ai.ok === false && ai.reason, 'disabled');
  const notification = nulls.notification.alert(
    { condition: 'stock_low', conditionKey: 'p', title: 't', body: 'b' },
    { id: 't', depth: 0, sqlite: null as unknown as Database.Database },
  );
  assert.deepEqual(notification, { ok: true, data: { sent: false } });
});

test('installId claim matches, mismatches with install_mismatch, and remains valid when absent', () => {
  const localId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';

  const matching = verifyLicense(
    signLicense(claims({ installId: localId, addons: ['CR-14'] }), PRIVATE_PEM),
    { publicKey: PUBLIC_PEM, now: TS, installId: localId },
  );
  assert.equal(matching.valid, true);
  assert.equal(matching.reason, 'ok');

  const mismatched = verifyLicense(
    signLicense(claims({ installId: localId, addons: ['CR-14'] }), PRIVATE_PEM),
    { publicKey: PUBLIC_PEM, now: TS, installId: otherId },
  );
  assert.equal(mismatched.valid, false);
  assert.equal(mismatched.readOnly, true);
  assert.equal(mismatched.reason, 'install_mismatch');

  setLicenseState(mismatched);
  try {
    assert.equal(writeGuard().ok, true);
    assert.equal(hasAddon('CR-14'), false);
    const gate = addonGate(hasAddon('CR-14'));
    assert.equal(gate.ok, false);
    if (!gate.ok) assert.equal(gate.status, 404);
  } finally {
    resetLicenseState();
  }

  const legacy = verifyLicense(
    signLicense(claims({ addons: ['CR-14'] }), PRIVATE_PEM),
    { publicKey: PUBLIC_PEM, now: TS, installId: otherId },
  );
  assert.equal(legacy.valid, true);
  assert.equal(legacy.reason, 'ok');
});

test('scripts/license-issue.ts embeds --install-id into signed license claims', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-issue-'));
  const claimsPath = join(dir, 'claims.json');
  const keyPath = join(dir, 'private.pem');
  const outPath = join(dir, 'license.json');
  const targetId = '33333333-3333-4333-8333-333333333333';

  writeFileSync(claimsPath, JSON.stringify(claims()));
  writeFileSync(keyPath, PRIVATE_PEM);

  const root = join(import.meta.dirname, '../..');
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '' };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(root, 'scripts/license-issue.ts'), '--claims', claimsPath, '--private', keyPath, '--install-id', targetId, '--out', outPath],
    { cwd: root, encoding: 'utf8', env },
  );
  assert.equal(res.status, 0, res.stderr);

  const loaded = loadLicense(outPath, { publicKey: PUBLIC_PEM, now: TS, installId: targetId });
  assert.equal(loaded.valid, true);
  assert.equal(loaded.claims?.installId, targetId);

  const wrong = loadLicense(outPath, { publicKey: PUBLIC_PEM, now: TS, installId: '44444444-4444-4444-8444-444444444444' });
  assert.equal(wrong.valid, false);
  assert.equal(wrong.reason, 'install_mismatch');
});
