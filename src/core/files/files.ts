import { createHash } from 'node:crypto';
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
  'video/mp4',
  'video/webm',
  'video/quicktime',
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
  };
}
