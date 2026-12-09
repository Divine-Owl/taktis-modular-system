import type { PortResult } from './result';
import type { Tx } from './tx';

export interface StoredFile {
  fileId: string;
  checksum: string;
  size: number;
}

export interface FileBytes {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  checksum: string;
}

export interface FilePort {
  store(
    input: { moduleId: string; filename: string; mimeType: string; bytes: Uint8Array },
    tx: Tx,
  ): Promise<PortResult<StoredFile>>;
  read(fileId: string): Promise<PortResult<FileBytes>>;
  signAccess(fileId: string, ttlSeconds: number): Promise<PortResult<{ url: string; expiresAt: string }>>;
}
