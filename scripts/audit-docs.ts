import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DOCS = join(ROOT, 'docs');

type CheckId = 'events' | 'ports' | 'tables' | 'features' | 'parse';

interface Violation {
  check: CheckId;
  file: string;
  line?: number;
  item: string;
  detail: string;
}

interface CheckResult {
  id: CheckId;
  label: string;
  checked: number;
  violations: Violation[];
  notes: string[];
}

const FEATURE_PREFIXES = new Set(['CR', 'WH', 'PR', 'SL', 'CT', 'CM', 'CB']);
const EVENT_SHAPE = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;

const MODULES: Array<{ dir: string; prefix: string; doc: string }> = [
  { dir: 'core', prefix: 'core_', doc: 'docs/modules/03-core.md' },
  { dir: 'warehouse', prefix: 'wh_', doc: 'docs/modules/01-warehouse.md' },
  { dir: 'production', prefix: 'prod_', doc: 'docs/modules/02-production.md' },
  { dir: 'sales', prefix: 'sales_', doc: 'docs/modules/04-sales.md' },
  { dir: 'content', prefix: 'cnt_', doc: 'docs/modules/05-content.md' },
  { dir: 'crm', prefix: 'crm_', doc: 'docs/modules/06-crm.md' },
  { dir: 'chatbot', prefix: 'bot_', doc: 'docs/modules/07-chatbot.md' },
];

const ACCEPTED_EVENT_EXCEPTIONS = new Map<string, string>([
  ['messaging.send', 'internal Core outbox transport command, not a domain event'],
]);

const ACCEPTED_LATER_FILES = new Map<string, string>([
  ['tests/gates/g8.test.ts', 'the deferred-feature guard enumerates LATER ids to assert absence'],
]);

const ACCEPTED_DOC_ONLY_TABLES = new Map<string, string>([
  ['wh_purchase_orders', 'WH-09 full purchase order lifecycle is deferred, documented as a later add-on'],
  ['wh_purchase_order_lines', 'WH-09 full purchase order lifecycle is deferred, documented as a later add-on'],
  ['wh_lots', 'WH-12 expiry tracking is a later add-on, not built in this release'],
  ['wh_lot_movements', 'WH-12 expiry tracking is a later add-on, not built in this release'],
  ['prod_stage_attachments', 'PR-09 stage attachments is a later add-on, not built in this release'],
  ['cnt_post_metrics', 'CT-09 post metrics is a later add-on, not built in this release'],
  ['cnt_utm_tags', 'CT-12 UTM tagging is a later add-on, not built in this release'],
]);

const results: CheckResult[] = [];

function walk(dir: string, accept: (file: string) => boolean): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next' || entry === '.git') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, accept));
    else if (accept(full)) out.push(full);
  }
  return out.sort();
}

function rel(file: string): string {
  return relative(ROOT, file).split('\\').join('/');
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

function lineOfLiteral(source: string, literal: string): number | undefined {
  const index = source.indexOf(literal);
  return index < 0 ? undefined : lineOf(source, index);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(text: string, name: string): boolean {
  if (text.includes('`' + name + '`')) return true;
  const re = new RegExp('(?<![A-Za-z0-9_.-])' + escapeRegExp(name) + '(?![A-Za-z0-9_.-])');
  return re.test(text);
}

function braceBody(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return source.slice(open + 1);
}

interface MethodSignature {
  arity: number;
  returnsPromise: boolean;
}

function countTopLevelCommas(params: string): number {
  let depth = 0;
  let commas = 0;
  for (const ch of params) {
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') depth += 1;
    else if (ch === '}' || ch === ')' || ch === ']' || ch === '>') depth -= 1;
    else if (ch === ',' && depth === 0) commas += 1;
  }
  return commas;
}

function methodSignatures(body: string): Map<string, MethodSignature> {
  const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const signatures = new Map<string, MethodSignature>();
  let depth = 0;
  let start = 0;
  const take = (segment: string): void => {
    const head = /^\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(segment);
    if (!head) return;
    const open = (head.index ?? 0) + head[0].length - 1;
    let parens = 1;
    let close = open + 1;
    for (; close < segment.length && parens > 0; close += 1) {
      if (segment[close] === '(') parens += 1;
      else if (segment[close] === ')') parens -= 1;
    }
    const params = segment.slice(open + 1, close - 1);
    const rest = segment.slice(close);
    const returnMatch = /^\s*:\s*([\s\S]+)$/.exec(rest);
    signatures.set(head[1], {
      arity: params.trim() === '' ? 0 : countTopLevelCommas(params) + 1,
      returnsPromise: returnMatch ? /^Promise\s*</.test(returnMatch[1].trim()) : false,
    });
  };
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '{' || ch === '(' || ch === '<') depth += 1;
    else if (ch === '}' || ch === ')' || ch === '>') depth -= 1;
    else if (ch === ';' && depth === 0) {
      take(cleaned.slice(start, i));
      start = i + 1;
    }
  }
  take(cleaned.slice(start));
  return signatures;
}

function tableNamesInDoc(text: string): Set<string> {
  const names = new Set<string>();
  let inTables = false;
  for (const line of text.split('\n')) {
    if (/^##\s+Tables\s*$/.test(line.trim())) {
      inTables = true;
      continue;
    }
    if (inTables && /^##\s+/.test(line)) break;
    if (!inTables || !line.trim().startsWith('|')) continue;
    const first = line.split('|')[1] ?? '';
    for (const match of first.matchAll(/`([a-z][a-z0-9_]*)`/g)) names.add(match[1]);
  }
  return names;
}

const tsFiles = walk(join(ROOT, 'src'), (file) => /\.(ts|tsx)$/.test(file));
const sqlFiles = walk(join(ROOT, 'drizzle'), (file) => /\.sql$/.test(file));
const testFiles = walk(join(ROOT, 'tests'), (file) => /\.(ts|tsx|sql)$/.test(file));

const integrationsPath = join(DOCS, '02-integrations.md');
const scopePath = join(DOCS, '05-scope-truncation.md');
const integrationsDoc = existsSync(integrationsPath) ? read(integrationsPath) : '';
const scopeDoc = existsSync(scopePath) ? read(scopePath) : '';

function runEvents(): CheckResult {
  const sources = new Map<string, { file: string; line?: number }>();
  const add = (name: string, file: string, line?: number): void => {
    if (ACCEPTED_EVENT_EXCEPTIONS.has(name)) return;
    if (!EVENT_SHAPE.test(name)) return;
    if (!sources.has(name)) sources.set(name, { file, line });
  };

  const catalogPath = join(ROOT, 'src/core/events/catalog.ts');
  if (existsSync(catalogPath)) {
    const source = read(catalogPath);
    const match = /EVENT_NAMES\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(source);
    if (match) {
      for (const entry of match[1].matchAll(/'([^']+)'/g)) {
        add(entry[1], rel(catalogPath), lineOf(source, (match.index ?? 0) + (entry.index ?? 0)));
      }
    }
  }

  for (const file of tsFiles.filter((item) => /\/src\/modules\/[^/]+\/manifest\.ts$/.test(item))) {
    const source = read(file);
    for (const block of source.matchAll(/eventsProduced\s*:\s*\[([\s\S]*?)\]/g)) {
      for (const entry of block[1].matchAll(/'([^']+)'/g)) {
        add(entry[1], rel(file), lineOfLiteral(source, entry[1]));
      }
    }
  }

  for (const file of tsFiles) {
    const source = read(file);
    source.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/\bevent\s*:\s*(['"])([^'"]+)\1/g)) {
        add(match[2], rel(file), index + 1);
      }
    });
  }

  for (const file of sqlFiles) {
    const source = read(file);
    source.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/\bevent\s*=\s*(['"])([^'"]+)\1/g)) {
        add(match[2], rel(file), index + 1);
      }
    });
  }

  const checkViolations: Violation[] = [];
  for (const [name, source] of sources) {
    if (!mentions(integrationsDoc, name)) {
      checkViolations.push({
        check: 'events',
        file: source.file,
        line: source.line,
        item: name,
        detail: 'event is not in docs/02-integrations.md',
      });
    }
  }
  const notes: string[] = [];
  for (const [name, reason] of ACCEPTED_EVENT_EXCEPTIONS) {
    notes.push(`accepted event exception ${name}: ${reason}`);
  }
  return { id: 'events', label: 'Event names documented', checked: sources.size, violations: checkViolations, notes };
}

function runPorts(): CheckResult {
  const portDir = join(ROOT, 'src/core/ports');
  const codePorts = new Map<string, { file: string; line: number; methods: Map<string, MethodSignature> }>();
  for (const file of walk(portDir, (item) => /\.ts$/.test(item))) {
    const source = read(file);
    for (const match of source.matchAll(/export\s+interface\s+([A-Za-z0-9_]+Port)\s*\{/g)) {
      const open = (match.index ?? 0) + match[0].length - 1;
      codePorts.set(match[1], {
        file: rel(file),
        line: lineOf(source, match.index ?? 0),
        methods: methodSignatures(braceBody(source, open)),
      });
    }
  }

  const documentedNames = new Set<string>();
  for (const match of integrationsDoc.matchAll(/\b([A-Z][A-Za-z0-9_]*Port)\b/g)) documentedNames.add(match[1]);

  const documentedMethods = new Map<string, Map<string, MethodSignature>>();
  for (const match of integrationsDoc.matchAll(/(?:export\s+)?interface\s+([A-Za-z0-9_]+Port)\s*\{/g)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    documentedMethods.set(match[1], methodSignatures(braceBody(integrationsDoc, open)));
  }

  const checkViolations: Violation[] = [];
  const notes: string[] = [];
  for (const [name, port] of codePorts) {
    if (!documentedNames.has(name)) {
      checkViolations.push({
        check: 'ports',
        file: port.file,
        line: port.line,
        item: name,
        detail: 'port interface is not documented in docs/02-integrations.md',
      });
      continue;
    }
    const documented = documentedMethods.get(name);
    if (!documented) {
      notes.push(`${name}: documented by name only, method comparison not possible`);
      continue;
    }
    for (const [method, expected] of documented) {
      const actual = port.methods.get(method);
      if (!actual) {
        checkViolations.push({
          check: 'ports',
          file: port.file,
          line: port.line,
          item: `${name}.${method}`,
          detail: 'method is documented but missing from the code interface',
        });
        continue;
      }
      if (actual.arity !== expected.arity) {
        checkViolations.push({
          check: 'ports',
          file: port.file,
          line: port.line,
          item: `${name}.${method}`,
          detail: `parameter count differs: docs ${expected.arity}, code ${actual.arity}`,
        });
      }
      if (actual.returnsPromise !== expected.returnsPromise) {
        checkViolations.push({
          check: 'ports',
          file: port.file,
          line: port.line,
          item: `${name}.${method}`,
          detail: expected.returnsPromise
            ? 'documented return type is a Promise, code return type is not'
            : 'documented return type is not a Promise, code return type is',
        });
      }
    }
    for (const method of port.methods.keys()) {
      if (!documented.has(method)) {
        checkViolations.push({
          check: 'ports',
          file: port.file,
          line: port.line,
          item: `${name}.${method}`,
          detail: 'method exists in code but is not documented',
        });
      }
    }
  }

  for (const name of documentedNames) {
    if (!codePorts.has(name)) {
      checkViolations.push({
        check: 'ports',
        file: 'docs/02-integrations.md',
        item: name,
        detail: 'port is documented but has no interface under src/core/ports',
      });
    }
  }

  return { id: 'ports', label: 'Port names and documented methods', checked: codePorts.size, violations: checkViolations, notes };
}

function runTables(): CheckResult {
  const checkViolations: Violation[] = [];
  const notes: string[] = [];
  const createdByModule = new Map<string, Map<string, { file: string; line: number }>>();
  const docTables = new Map<string, Set<string>>();
  const knownDirs = new Map<string, (typeof MODULES)[number]>(
    MODULES.map((module): [string, (typeof MODULES)[number]] => [module.dir, module]),
  );

  for (const module of MODULES) {
    const docPath = join(ROOT, module.doc);
    if (!existsSync(docPath)) {
      checkViolations.push({
        check: 'tables',
        file: module.doc,
        item: module.dir,
        detail: 'module documentation file is missing',
      });
      docTables.set(module.dir, new Set<string>());
      continue;
    }
    docTables.set(module.dir, tableNamesInDoc(read(docPath)));
  }

  for (const file of sqlFiles) {
    const parts = rel(file).split('/');
    const dir = parts[1] ?? '';
    const module = knownDirs.get(dir);
    if (!module) {
      checkViolations.push({
        check: 'tables',
        file: rel(file),
        item: dir,
        detail: 'SQL lives in an unknown module directory',
      });
      continue;
    }
    const source = read(file);
    const created = createdByModule.get(dir) ?? new Map<string, { file: string; line: number }>();
    for (const match of source.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_]+)/gi)) {
      created.set(match[1], { file: rel(file), line: lineOf(source, match.index ?? 0) });
    }
    createdByModule.set(dir, created);
  }

  let checked = 0;
  for (const module of MODULES) {
    const created = createdByModule.get(module.dir) ?? new Map<string, { file: string; line: number }>();
    checked += created.size;
    const documented = docTables.get(module.dir) ?? new Set<string>();

    for (const [table, source] of created) {
      if (!table.startsWith(module.prefix)) {
        checkViolations.push({
          check: 'tables',
          file: source.file,
          line: source.line,
          item: table,
          detail: `table prefix does not belong to module directory ${module.dir}`,
        });
      }
      if (!documented.has(table)) {
        const otherOwner = MODULES.find((candidate) => candidate.dir !== module.dir && (docTables.get(candidate.dir) ?? new Set<string>()).has(table));
        checkViolations.push({
          check: 'tables',
          file: source.file,
          line: source.line,
          item: table,
          detail: otherOwner
            ? `table is documented under ${otherOwner.doc} instead of ${module.doc}`
            : `table is missing from ${module.doc}`,
        });
      }
    }

    for (const table of documented) {
      if (created.has(table)) continue;
      const exception = ACCEPTED_DOC_ONLY_TABLES.get(table);
      if (exception) {
        notes.push(`accepted doc-only table ${table}: ${exception}`);
        continue;
      }
      checkViolations.push({
        check: 'tables',
        file: module.doc,
        item: table,
        detail: `documented table has no CREATE TABLE under drizzle/${module.dir}`,
      });
    }
  }

  for (const [table, reason] of ACCEPTED_DOC_ONLY_TABLES) {
    if (MODULES.some((module) => (createdByModule.get(module.dir) ?? new Map<string, { file: string; line: number }>()).has(table))) {
      notes.push(`accepted doc-only table ${table} now exists; exception can be removed (${reason})`);
    }
  }

  return { id: 'tables', label: 'Table ownership and module docs', checked, violations: checkViolations, notes };
}

function parseVerdicts(): { verdicts: Map<string, string>; counts: Record<string, number> } {
  const verdicts = new Map<string, string>();
  const start = scopeDoc.indexOf('## Appendix: full classification');
  const appendix = start >= 0 ? scopeDoc.slice(start) : '';
  for (const line of appendix.split('\n')) {
    const match = /^\|\s*([A-Z]{2}-\d{2})\s*\|[^|]*\|\s*(KEEP|SIMPLIFY|ADD-ON|LATER)\s*\|/.exec(line);
    if (match) verdicts.set(match[1], match[2]);
  }
  const counts: Record<string, number> = { KEEP: 0, SIMPLIFY: 0, 'ADD-ON': 0, LATER: 0 };
  for (const verdict of verdicts.values()) counts[verdict] += 1;
  return { verdicts, counts };
}

function runFeatures(): CheckResult {
  const { verdicts, counts } = parseVerdicts();
  const mvp = new Set([...verdicts].filter(([, verdict]) => verdict !== 'LATER').map(([id]) => id));
  const later = new Set([...verdicts].filter(([, verdict]) => verdict === 'LATER').map(([id]) => id));
  const checkViolations: Violation[] = [];
  const notes: string[] = [];
  let checked = 0;

  for (const file of [...tsFiles, ...sqlFiles, ...testFiles]) {
    const source = read(file);
    source.split('\n').forEach((text, index) => {
      for (const match of text.matchAll(/\b([A-Z]{2})-(\d+)\b/g)) {
        const id = match[0];
        if (!FEATURE_PREFIXES.has(match[1])) continue;
        checked += 1;
        if (!/^[A-Z]{2}-\d{2}$/.test(id)) {
          checkViolations.push({
            check: 'features',
            file: rel(file),
            line: index + 1,
            item: id,
            detail: 'feature id does not match ^[A-Z]{2}-\\d{2}$',
          });
          continue;
        }
        if (!verdicts.has(id)) {
          checkViolations.push({
            check: 'features',
            file: rel(file),
            line: index + 1,
            item: id,
            detail: 'feature id is not in the scope verdict table',
          });
          continue;
        }
        if (!later.has(id)) continue;
        const exception = ACCEPTED_LATER_FILES.get(rel(file));
        if (exception) {
          if (!notes.includes(`${rel(file)}: ${exception}`)) notes.push(`${rel(file)}: ${exception}`);
          continue;
        }
        checkViolations.push({
          check: 'features',
          file: rel(file),
          line: index + 1,
          item: id,
          detail: `LATER feature id appears in shipped code or tests (${verdicts.get(id)})`,
        });
      }
    });
  }

  notes.push(`parsed verdicts: ${verdicts.size} total, ${mvp.size} MVP, ${later.size} LATER`);
  notes.push(`verdict counts: KEEP ${counts.KEEP}, SIMPLIFY ${counts.SIMPLIFY}, ADD-ON ${counts['ADD-ON']}, LATER ${counts.LATER}`);
  return { id: 'features', label: 'Feature id format and scope verdict', checked, violations: checkViolations, notes };
}

function runParseIntegrity(): CheckResult {
  const checkViolations: Violation[] = [];
  let checked = 0;
  const assert = (condition: boolean, file: string, item: string, detail: string): void => {
    checked += 1;
    if (!condition) checkViolations.push({ check: 'parse', file, item, detail });
  };

  assert(integrationsDoc.length > 0, 'docs/02-integrations.md', 'document', 'documentation file is missing or empty');
  assert(scopeDoc.length > 0, 'docs/05-scope-truncation.md', 'document', 'documentation file is missing or empty');
  const { verdicts, counts } = parseVerdicts();
  assert(verdicts.size > 0, 'docs/05-scope-truncation.md', 'verdict table', 'no feature verdict rows parsed');
  assert(counts.LATER > 0, 'docs/05-scope-truncation.md', 'LATER verdicts', 'no LATER rows parsed');
  assert(counts.KEEP > 0, 'docs/05-scope-truncation.md', 'KEEP verdicts', 'no KEEP rows parsed');
  assert(integrationsDoc.includes('## 3. Event catalog'), 'docs/02-integrations.md', 'event catalog', 'event catalog section is missing');
  assert(/interface\s+[A-Za-z0-9_]+Port\s*\{/.test(integrationsDoc), 'docs/02-integrations.md', 'port interfaces', 'no port interface block found');

  for (const module of MODULES) {
    assert(existsSync(join(ROOT, module.doc)), module.doc, module.dir, 'module documentation file is missing');
  }

  return { id: 'parse', label: 'Documentation parse integrity', checked, violations: checkViolations, notes: [] };
}

results.push(runEvents());
results.push(runPorts());
results.push(runTables());
results.push(runFeatures());
results.push(runParseIntegrity());

console.log('TAKTIS docs-to-code audit');
console.log(`root: ${ROOT}`);
console.log(`command: npx tsx scripts/audit-docs.ts`);

for (const result of results) {
  console.log('');
  console.log(`[${result.id}] ${result.label}: ${result.checked} checked, ${result.violations.length} violation(s)`);
  for (const note of result.notes) console.log(`  note: ${note}`);
  for (const violation of result.violations) {
    const where = violation.line ? `${violation.file}:${violation.line}` : violation.file;
    console.log(`  ${where}  ${violation.item}  ${violation.detail}`);
  }
}

const total = results.reduce((sum, result) => sum + result.violations.length, 0);
console.log('');
for (const result of results) {
  console.log(`summary ${result.id}: ${result.checked} checked, ${result.violations.length} violation(s)`);
}
console.log(`summary total: ${results.length} checks, ${total} violation(s)`);

if (total > 0) {
  console.log('audit-docs: FAILED');
  process.exit(1);
}
console.log('audit-docs: clean');
