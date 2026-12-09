import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');

function run(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '' };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/check-deps.ts'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
}

test('declared dependencies match the frozen list', () => {
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /all frozen/);
});

test('an extra dependency fails the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taktis-deps-'));
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ dependencies: { next: '^15.1.0' }, devDependencies: { typescript: '^5.7.2', lodash: '^4.17.21' } }),
    );
    const result = run(['--root', dir]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /lodash/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
