import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FileBytes, FilePort, StoredFile } from '../ports/file';
import { fail, ok } from '../ports/result';
import type { Tx } from '../ports/tx';

export const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/csv',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export interface FileRow {
  id: string;
  module_id: string;
  path: string;
  filename: string;
  mime_type: string;
  size: number;
  checksum: string;
  created_at: string;
}

export function filesDir(): string {
  return resolve(process.env.FILES_DIR ?? './var/files');
}

function secret(): string {
  return process.env.FILE_SECRET ?? process.env.SESSION_SECRET ?? 'dev-file-secret';
}

export function storeFile(
  tx: Tx,
  input: { moduleId: string; filename: string; mimeType: string; bytes: Uint8Array },
  options: { maxBytes?: number; now?: Date } = {},
): StoredFile {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!ALLOWED_MIME.has(input.mimeType)) throw new Error(`unsupported mime type: ${input.mimeType}`);
  if (input.bytes.byteLength > maxBytes) throw new Error(`file exceeds ${maxBytes} bytes`);
  if (input.bytes.byteLength === 0) throw new Error('file is empty');

  const now = options.now ?? new Date();
  const checksum = createHash('sha256').update(input.bytes).digest('hex');
  const id = randomUUID();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const relative = join(year, month, id);
  const absolute = join(filesDir(), relative);

  mkdirSync(join(filesDir(), year, month), { recursive: true });
  writeFileSync(absolute, input.bytes);

  tx.sqlite
    .prepare(
      `INSERT INTO core_files (id, module_id, path, filename, mime_type, size, checksum, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.moduleId, relative, input.filename, input.mimeType, input.bytes.byteLength, checksum, now.toISOString());

  return { fileId: id, checksum, size: input.bytes.byteLength };
}

export function getFileRow(sqlite: Database.Database, fileId: string): FileRow | null {
  return (sqlite.prepare('SELECT * FROM core_files WHERE id = ?').get(fileId) as FileRow | undefined) ?? null;
}

export function readStoredFile(sqlite: Database.Database, fileId: string): FileBytes | null {
  const row = getFileRow(sqlite, fileId);
  if (!row) return null;
  const absolute = join(filesDir(), row.path);
  if (!existsSync(absolute)) return null;
  if (statSync(absolute).size !== row.size) return null;
  const bytes = new Uint8Array(readFileSync(absolute));
  const checksum = createHash('sha256').update(bytes).digest('hex');
  if (checksum !== row.checksum) throw new Error('file checksum mismatch');
  return { filename: row.filename, mimeType: row.mime_type, bytes, checksum };
}

export interface SignedAccess {
  url: string;
  expiresAt: string;
}

export function signAccess(
  sqlite: Database.Database,
  fileId: string,
  ttlSeconds: number,
  options: { now?: Date; path?: string } = {},
): SignedAccess {
  if (!getFileRow(sqlite, fileId)) throw new Error(`file not found: ${fileId}`);
  const now = options.now ?? new Date();
  const expires = Math.floor(now.getTime() / 1000) + ttlSeconds;
  const signature = createHmac('sha256', secret()).update(`${fileId}.${expires}`).digest('hex');
  const base = options.path ?? `/api/files/${fileId}`;
  return { url: `${base}?expires=${expires}&sig=${signature}`, expiresAt: new Date(expires * 1000).toISOString() };
}

export function verifyAccess(
  fileId: string,
  expires: number,
  signature: string,
  options: { now?: Date } = {},
): boolean {
  const now = options.now ?? new Date();
  if (!Number.isFinite(expires) || expires * 1000 <= now.getTime()) return false;
  const expected = createHmac('sha256', secret()).update(`${fileId}.${expires}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function fileRowCount(sqlite: Database.Database, fileId: string): number {
  return getFileRow(sqlite, fileId) ? 1 : 0;
}

export function createFilePort(sqlite: Database.Database): FilePort {
  return {
    store(input, tx: Tx) {
      try {
        return ok(storeFile(tx, input));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'file store failed';
        const reason = message.startsWith('unsupported mime') || message.startsWith('file exceeds') ? 'conflict' : 'unavailable';
        return fail(reason, message);
      }
    },
    async read(fileId) {
      const file = readStoredFile(sqlite, fileId);
      if (!file) return fail('unavailable', `file ${fileId} not found`);
      return ok(file);
    },
    async signAccess(fileId, ttlSeconds) {
      try {
        return ok(signAccess(sqlite, fileId, ttlSeconds));
      } catch (error) {
        return fail('unavailable', error instanceof Error ? error.message : 'sign failed');
      }
    },
  };
}
