import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');

function childEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '' };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function run(script: string, args: string[], cwd = root) {
  return spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd,
    encoding: 'utf8',
    env: childEnv(),
  });
}

test('test runner discovers .test.ts files', () => {
  const result = run(join(root, 'scripts/run-tests.ts'), ['--list']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /tests\/toolchain\.test\.ts/);
});

test('test runner exits non-zero when a test fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-runner-'));
  try {
    const failing = join(dir, 'failing.test.ts');
    writeFileSync(
      failing,
      "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('always fails', () => { assert.equal(1, 2); });\n",
    );
    const result = run(join(root, 'scripts/run-tests.ts'), [failing]);
    assert.notEqual(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boundary check rejects a module importing another module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-boundary-'));
  try {
    mkdirSync(join(dir, 'src/modules/warehouse'), { recursive: true });
    mkdirSync(join(dir, 'src/modules/sales'), { recursive: true });
    writeFileSync(join(dir, 'src/modules/sales/index.ts'), 'export const x = 1;\n');
    writeFileSync(
      join(dir, 'src/modules/warehouse/index.ts'),
      "import { x } from '@/modules/sales';\nexport const y = x;\n",
    );
    const result = run(join(root, 'scripts/check-boundaries.ts'), ['--root', dir]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /module "warehouse" imports module "sales"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boundary check rejects core importing a module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-boundary-'));
  try {
    mkdirSync(join(dir, 'src/core/db'), { recursive: true });
    mkdirSync(join(dir, 'src/modules/warehouse'), { recursive: true });
    writeFileSync(join(dir, 'src/modules/warehouse/index.ts'), 'export const x = 1;\n');
    writeFileSync(
      join(dir, 'src/core/db/index.ts'),
      "import { x } from '@/modules/warehouse';\nexport const y = x;\n",
    );
    const result = run(join(root, 'scripts/check-boundaries.ts'), ['--root', dir]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /core imports a module/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boundary check accepts the current tree', () => {
  const result = run(join(root, 'scripts/check-boundaries.ts'), []);
  assert.equal(result.status, 0, result.stderr);
});
