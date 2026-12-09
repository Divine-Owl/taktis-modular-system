import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

interface Violation {
  file: string;
  line: number;
  spec: string;
  rule: string;
}

const argv = process.argv.slice(2);
const rootIndex = argv.indexOf('--root');
const root = rootIndex >= 0 ? resolve(argv[rootIndex + 1]) : resolve(import.meta.dirname, '..');
const srcRoot = join(root, 'src');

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
      walk(full, acc);
    } else if (/\.tsx?$/.test(entry) && !/\.d\.ts$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

const IMPORT_PATTERN =
  /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiers(source: string): Array<{ line: number; spec: string }> {
  const out: Array<{ line: number; spec: string }> = [];
  const lines = source.split('\n');
  lines.forEach((text, index) => {
    IMPORT_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IMPORT_PATTERN.exec(text)) !== null) {
      out.push({ line: index + 1, spec: match[1] ?? match[2] });
    }
  });
  return out;
}

function resolveSpecifier(from: string, spec: string): string | null {
  if (spec.startsWith('@/')) return join(srcRoot, spec.slice(2));
  if (spec.startsWith('.')) return resolve(dirname(from), spec);
  return null;
}

function moduleOf(target: string): string | null {
  const rel = relative(srcRoot, target);
  const parts = rel.split(sep);
  if (parts[0] === 'modules' && parts.length > 1) return parts[1];
  return null;
}

const violations: Violation[] = [];
const files = walk(srcRoot, []);

for (const file of files) {
  const relFile = relative(root, file);
  const ownModule = moduleOf(file);
  const source = readFileSync(file, 'utf8');

  for (const { line, spec } of specifiers(source)) {
    const target = resolveSpecifier(file, spec);
    if (!target) continue;
    const relTarget = relative(root, target);

    if (ownModule) {
      const otherModule = moduleOf(target);
      if (otherModule && otherModule !== ownModule) {
        violations.push({
          file: relFile,
          line,
          spec,
          rule: `module "${ownModule}" imports module "${otherModule}"`,
        });
      }
      if (relTarget.split(sep)[0] === 'src' && relTarget.split(sep)[1] === 'app') {
        violations.push({ file: relFile, line, spec, rule: 'module imports an app route' });
      }
      continue;
    }

    if (!/^src[\\/]core[\\/]/.test(relFile)) continue;
    // The registry is the composition root: it is the one place that names modules.
    if (/registry(\.generated)?\.ts$/.test(file)) continue;
    if (/^src[\\/]modules[\\/]/.test(relTarget)) {
      violations.push({ file: relFile, line, spec, rule: 'core imports a module' });
    }
  }
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`${v.file}:${v.line}  ${v.rule}  (${v.spec})`);
  }
  console.error(`\ncheck-boundaries: ${violations.length} violation(s)`);
  process.exit(1);
}

console.log(`check-boundaries: ${files.length} files, 0 violations`);
