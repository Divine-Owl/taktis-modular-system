import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);

function walk(dir: string, acc: string[]): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue;
      walk(full, acc);
    } else if (/\.test\.tsx?$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

const explicit = argv.filter((a) => !a.startsWith('--'));
const files = explicit.length > 0 ? explicit.map((f) => resolve(root, f)) : walk(join(root, 'tests'), []);

if (files.length === 0) {
  console.error('run-tests: no test files found under tests/');
  process.exit(1);
}

if (argv.includes('--list')) {
  for (const f of files) console.log(f.slice(root.length + 1));
  process.exit(0);
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: '',
  TSX_TSCONFIG_PATH: join(root, 'tests/tsconfig.json'),
};
delete env.NODE_TEST_CONTEXT;

const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=spec', ...files], {
  cwd: root,
  stdio: 'inherit',
  env,
});

process.exit(result.status ?? 1);
