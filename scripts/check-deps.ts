import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const rootFlag = argv.indexOf('--root');
const root = rootFlag >= 0 ? resolve(argv[rootFlag + 1]) : resolve(import.meta.dirname, '..');
const FROZEN = new Set([
  'next',
  'react',
  'react-dom',
  'better-sqlite3',
  'drizzle-orm',
  'drizzle-kit',
  'tailwindcss',
  'zod',
  'lucide-react',
  'typescript',
  'tsx',
  '@types/node',
  '@types/react',
  '@types/react-dom',
  '@types/better-sqlite3',
]);

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const declared = new Set([
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
]);

const extra = [...declared].filter((name) => !FROZEN.has(name)).sort();
const missing = [...FROZEN].filter((name) => !declared.has(name)).sort();

if (extra.length > 0) {
  console.error(`check-deps: dependency not on the frozen list: ${extra.join(', ')}`);
}
if (missing.length > 0) {
  console.error(`check-deps: frozen dependency not declared: ${missing.join(', ')}`);
}
if (extra.length > 0 || missing.length > 0) process.exit(1);

console.log(`check-deps: ${declared.size} direct dependencies, all frozen`);
