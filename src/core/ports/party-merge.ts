import type { Tx } from './tx';

export interface PartyMergePort {
  /** Updates only this module's rows. Idempotent: running twice is safe. */
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): Promise<void>;
}
