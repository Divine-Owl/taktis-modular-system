import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type Database from 'better-sqlite3';

export type Row = Record<string, unknown>;

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 quoting with LF line endings and no BOM. */
export function toCsv(rows: Row[], columns?: string[]): string {
  const header = columns ?? (rows.length > 0 ? Object.keys(rows[0]) : []);
  const lines = [header.map(cell).join(',')];
  for (const row of rows) lines.push(header.map((column) => cell(row[column])).join(','));
  return `${lines.join('\n')}\n`;
}

export interface BaseExportOptions {
  sqlite: Database.Database;
  outDir: string;
  /** One row supplier per installed module; each writes `<module>.csv`. */
  modules: Record<string, () => Row[]>;
  now?: Date;
}

export interface BaseExportResult {
  database: string;
  csvFiles: string[];
}

/**
 * CR-20 base: the SQLite file plus one CSV per module. Full zip with stored
 * files is the add-on and is not built here.
 */
export function exportBase(options: BaseExportOptions): BaseExportResult {
  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });
  const database = join(outDir, 'export.db');
  options.sqlite.exec(`VACUUM INTO '${database.replace(/'/g, "''")}'`);

  const csvFiles: string[] = [];
  for (const [moduleId, supplier] of Object.entries(options.modules).sort(([a], [b]) => a.localeCompare(b))) {
    const path = join(outDir, `${moduleId}.csv`);
    writeFileSync(path, toCsv(supplier()));
    csvFiles.push(path);
  }
  return { database, csvFiles };
}
