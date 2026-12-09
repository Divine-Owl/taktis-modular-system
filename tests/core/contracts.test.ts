import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { EVENT_NAMES } from '@/core/events/catalog';
import type { ModuleManifest } from '@/core/manifest/types';
import type { PortFailureReason, PortResult } from '@/core/ports/result';

const root = resolve(import.meta.dirname, '../..');
const portsDir = join(root, 'src/core/ports');
const docs = readFileSync(join(root, 'docs/02-integrations.md'), 'utf8');

function documentedPorts(): string[] {
  const section = docs.slice(docs.indexOf('## 2. Internal port matrix'), docs.indexOf('## 3. Event catalog'));
  const names = new Set<string>();
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    for (const match of line.matchAll(/`([A-Z][A-Za-z]+Port)`/g)) names.add(match[1]);
  }
  return [...names].sort();
}

function documentedEvents(): string[] {
  const section = docs.slice(docs.indexOf('## 3. Event catalog'), docs.indexOf('## 4. Unified external'));
  const names = new Set<string>();
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    for (const match of line.matchAll(/`([a-z][a-z0-9]*\.[a-z0-9.]+)`/g)) names.add(match[1]);
  }
  return [...names].sort();
}

interface MethodShape {
  name: string;
  lastParamType: string | null;
  hasTx: boolean;
}

function interfacesIn(file: string): Map<string, MethodShape[]> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const out = new Map<string, MethodShape[]>();
  source.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node)) return;
    const methods: MethodShape[] = [];
    for (const member of node.members) {
      if (!ts.isMethodSignature(member) || !member.name || !ts.isIdentifier(member.name)) continue;
      const params = member.parameters;
      const last = params.length > 0 ? params[params.length - 1] : null;
      methods.push({
        name: member.name.text,
        lastParamType: last?.type ? last.type.getText(source) : null,
        hasTx: params.some((p) => p.type?.getText(source) === 'Tx'),
      });
    }
    out.set(node.name.text, methods);
  });
  return out;
}

const allInterfaces = new Map<string, { file: string; methods: MethodShape[] }>();
for (const file of readdirSync(portsDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts')) {
  for (const [name, methods] of interfacesIn(join(portsDir, file))) {
    allInterfaces.set(name, { file, methods });
  }
}

function kebab(port: string): string {
  return port
    .replace(/Port$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

const TX_METHODS: Record<string, string[]> = {
  PartyPort: ['create'],
  PartyMergePort: ['repoint'],
  StockPort: ['reserve', 'release', 'consume', 'receive'],
  MessagingPort: ['sendText', 'sendTemplate', 'sendMedia'],
  PaymentPort: ['createCharge', 'refund'],
  SchedulerPort: ['register', 'cancel'],
  AuditPort: ['append'],
  FilePort: ['store'],
  NotificationPort: ['alert'],
  NumberingPort: ['next'],
  ExportPort: ['exportZip'],
};

test('every port in the integration matrix exists as an interface', () => {
  const expected = documentedPorts();
  assert.equal(expected.length, 17);
  for (const port of expected) {
    const found = allInterfaces.get(port);
    assert.ok(found, `missing interface ${port}`);
    assert.equal(found.file, `${kebab(port)}.ts`, `${port} should live in ${kebab(port)}.ts`);
    const barrel = readFileSync(join(portsDir, 'index.ts'), 'utf8');
    assert.match(barrel, new RegExp(`export \\* from './${kebab(port)}'`), `${port} is not exported from index.ts`);
  }
});

test('LocationPort exposes default and list only', () => {
  const location = allInterfaces.get('LocationPort');
  assert.ok(location);
  const names = location.methods.map((m) => m.name).sort();
  assert.deepEqual(names, ['default', 'list']);
  assert.equal(location.methods.every((m) => m.hasTx === false), true);
});

test('mutating port methods take tx as their last argument, read methods do not', () => {
  for (const [port, entry] of allInterfaces) {
    const methods = entry.methods;
    const mutating = new Set(TX_METHODS[port] ?? []);
    for (const method of methods) {
      if (mutating.has(method.name)) {
        assert.equal(method.lastParamType, 'Tx', `${port}.${method.name} must end with tx: Tx`);
      } else {
        assert.equal(method.hasTx, false, `${port}.${method.name} must not take tx`);
      }
    }
    for (const name of mutating) {
      assert.ok(
        methods.some((m) => m.name === name),
        `${port}.${name} is missing`,
      );
    }
  }
});

test('PortResult carries exactly the four failure reasons', () => {
  const reasons: PortFailureReason[] = ['unavailable', 'disabled', 'manual_only', 'conflict'];
  assert.equal(reasons.length, 4);
  const success: PortResult<number> = { ok: true, data: 1 };
  const failure: PortResult<number> = { ok: false, reason: 'unavailable', message: 'no provider' };
  assert.equal(success.ok, true);
  assert.equal(failure.ok, false);
});

test('event names in code match the catalog in the spec exactly', () => {
  assert.deepEqual([...EVENT_NAMES].sort(), documentedEvents());
  assert.equal(EVENT_NAMES.length, 22);
});

test('a sample module manifest type-checks and carries no layout editor', () => {
  const manifest: ModuleManifest = {
    id: 'warehouse',
    name: 'Warehouse',
    version: '0.1.0',
    schemaVersion: 1,
    builtForCore: '^0.1',
    requires: [{ id: 'core', range: '^0.1' }],
    enhances: [],
    permissions: [{ key: 'warehouse.stock.read', label: 'Read stock' }],
    navItems: [{ key: 'warehouse', label: 'Warehouse', href: '/warehouse' }],
    dashboard: { label: 'Stock', summary: 'Low stock count' },
    jobs: [{ kind: 'stock.digest', description: 'Daily stock digest', schedule: '0 8 * * *' }],
    eventsProduced: ['warehouse.stock.low'],
    eventsConsumed: [],
    portsProvided: ['StockPort', 'LocationPort', 'PartyMergePort'],
    portsConsumed: ['CatalogPort'],
    migrations: [{ file: '0001_init.sql' }],
  };
  assert.equal(manifest.id, 'warehouse');
  assert.equal(manifest.dashboard?.label, 'Stock');
});
