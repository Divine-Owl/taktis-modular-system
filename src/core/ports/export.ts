import type { PortResult } from './result';
import type { Tx } from './tx';

export interface ExportPort {
  exportZip(
    input: { moduleIds: string[] },
    tx: Tx,
  ): Promise<PortResult<{ bytes: Uint8Array; checksum: string }>>;
}
