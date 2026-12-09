import type { PortResult } from './result';
import type { Tx } from './tx';

export interface NumberingPort {
  next(
    input: { documentType: string; scope?: string },
    tx: Tx,
  ): PortResult<{ value: string; sequence: number }>;
}
