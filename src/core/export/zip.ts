import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type Database from 'better-sqlite3';
import type { ExportPort } from '../ports/export';
import { ok, type PortResult } from '../ports/result';
import type { Tx } from '../ports/tx';
import { filesDir } from '../files/files';

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
const UTF8_FLAG = 0x0800;

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface ZipManifestFile {
  path: string;
  size: number;
  sha256: string;
  status: 'included' | 'missing';
}

export interface ZipManifest {
  format: 'taktis-export';
  version: 1;
  generatedAt: string;
  moduleIds: string[];
  database: { path: string; size: number; sha256: string };
  files: ZipManifestFile[];
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(now: Date): { time: number; date: number } {
  const year = Math.max(1980, now.getUTCFullYear());
  return {
    time: (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | Math.floor(now.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate(),
  };
}

function u16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function u32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value, true);
}

/** Stored (method 0) ZIP. No dependency, and every entry keeps its exact bytes. */
export function createZip(entries: ZipEntry[], now = new Date()): Uint8Array {
  const { time, date } = dosDateTime(now);
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const crc = crc32(entry.bytes);
    const local = new Uint8Array(30 + name.byteLength + entry.bytes.byteLength);
    const localView = new DataView(local.buffer);
    u32(localView, 0, LOCAL_HEADER);
    u16(localView, 4, 20);
    u16(localView, 6, UTF8_FLAG);
    u16(localView, 8, 0);
    u16(localView, 10, time);
    u16(localView, 12, date);
    u32(localView, 14, crc);
    u32(localView, 18, entry.bytes.byteLength);
    u32(localView, 22, entry.bytes.byteLength);
    u16(localView, 26, name.byteLength);
    u16(localView, 28, 0);
    local.set(name, 30);
    local.set(entry.bytes, 30 + name.byteLength);
    locals.push(local);

    const central = new Uint8Array(46 + name.byteLength);
    const centralView = new DataView(central.buffer);
    u32(centralView, 0, CENTRAL_HEADER);
    u16(centralView, 4, 20);
    u16(centralView, 6, 20);
    u16(centralView, 8, UTF8_FLAG);
    u16(centralView, 10, 0);
    u16(centralView, 12, time);
    u16(centralView, 14, date);
    u32(centralView, 16, crc);
    u32(centralView, 20, entry.bytes.byteLength);
    u32(centralView, 24, entry.bytes.byteLength);
    u16(centralView, 28, name.byteLength);
    u16(centralView, 30, 0);
    u16(centralView, 32, 0);
    u16(centralView, 34, 0);
    u16(centralView, 36, 0);
    u32(centralView, 38, 0);
    u32(centralView, 42, offset);
    central.set(name, 46);
    centrals.push(central);

    offset += local.byteLength;
  }

  const centralSize = centrals.reduce((sum, central) => sum + central.byteLength, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  u32(endView, 0, END_OF_CENTRAL);
  u16(endView, 4, 0);
  u16(endView, 6, 0);
  u16(endView, 8, entries.length);
  u16(endView, 10, entries.length);
  u32(endView, 12, centralSize);
  u32(endView, 16, offset);
  u16(endView, 20, 0);

  return Buffer.concat([...locals, ...centrals, end]);
}

/** Reader for stored entries, used by restore and tests. */
export function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let endOffset = -1;
  for (let offset = bytes.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) === END_OF_CENTRAL) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset === -1) throw new Error('not a zip: end of central directory not found');
  const count = view.getUint16(endOffset + 10, true);
  let cursor = view.getUint32(endOffset + 16, true);

  const out = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(cursor, true) !== CENTRAL_HEADER) throw new Error('not a zip: bad central header');
    const method = view.getUint16(cursor + 10, true);
    if (method !== 0) throw new Error(`unsupported zip method ${method}`);
    const size = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    out.set(name, bytes.subarray(start, start + size));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

export interface FullExportOptions {
  sqlite: Database.Database;
  moduleIds: string[];
  filesRoot?: string;
  now?: Date;
}

export interface FullExportResult {
  bytes: Uint8Array;
  checksum: string;
  manifest: ZipManifest;
}

interface FileRow {
  module_id: string;
  path: string;
  filename: string;
  size: number;
}

/**
 * CR-20 add-on: one zip with the SQLite database, every stored file, and a
 * checksum manifest. Only the calling process reads the disk; no route here.
 */
export function exportFullZip(options: FullExportOptions): FullExportResult {
  const now = options.now ?? new Date();
  const root = resolve(options.filesRoot ?? filesDir());
  const database = options.sqlite.serialize();
  const databaseChecksum = createHash('sha256').update(database).digest('hex');

  const filter = options.moduleIds.length > 0 ? options.moduleIds : null;
  const rows = options.sqlite
    .prepare(
      `SELECT module_id, path, filename, size FROM core_files
       ${filter ? `WHERE module_id IN (${filter.map(() => '?').join(', ')})` : ''}
       ORDER BY path`,
    )
    .all(...(filter ?? [])) as FileRow[];

  const entries: ZipEntry[] = [{ name: 'taktis.db', bytes: new Uint8Array(database) }];
  const manifestFiles: ZipManifestFile[] = [];
  for (const row of rows) {
    const absolute = join(root, row.path);
    const zipName = `files/${row.path.replace(/\\/g, '/')}`;
    if (!existsSync(absolute)) {
      manifestFiles.push({ path: zipName, size: row.size, sha256: '', status: 'missing' });
      continue;
    }
    const bytes = new Uint8Array(readFileSync(absolute));
    entries.push({ name: zipName, bytes });
    manifestFiles.push({
      path: zipName,
      size: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      status: 'included',
    });
  }

  const manifest: ZipManifest = {
    format: 'taktis-export',
    version: 1,
    generatedAt: now.toISOString(),
    moduleIds: options.moduleIds,
    database: { path: 'taktis.db', size: database.byteLength, sha256: databaseChecksum },
    files: manifestFiles,
  };
  entries.push({ name: 'manifest.json', bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) });

  const bytes = createZip(entries, now);
  return { bytes, checksum: createHash('sha256').update(bytes).digest('hex'), manifest };
}

/** ExportPort binding. The run row is written in the caller's transaction. */
export function createExportPort(sqlite: Database.Database, options: { filesRoot?: string } = {}): ExportPort {
  return {
    exportZip(input, tx: Tx): PortResult<{ bytes: Uint8Array; checksum: string }> {
      if (input.moduleIds.some((id) => id.trim() === '')) {
        return { ok: false, reason: 'conflict', message: 'module id is required' };
      }
      const result = exportFullZip({ sqlite, moduleIds: input.moduleIds, filesRoot: options.filesRoot });
      tx.sqlite
        .prepare('INSERT INTO core_export_runs (id, module_ids, path, checksum, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(
          randomUUID(),
          input.moduleIds.join(','),
          'download',
          result.checksum,
          new Date().toISOString(),
        );
      return ok({ bytes: result.bytes, checksum: result.checksum });
    },
  };
}
