import type { PortResult } from './result';
import type { Tx } from './tx';

export type PartyType = 'customer' | 'supplier' | 'both';

export interface Party {
  partyId: string;
  name: string;
  phone: string | null;
  email: string | null;
  type: PartyType;
  tags: string[];
  doNotContact: boolean;
}

export interface PartyPort {
  resolve(input: {
    phone?: string;
    email?: string;
    channel?: string;
    externalId?: string;
  }): Promise<PortResult<Party | null>>;
  create(
    input: {
      name: string;
      phone?: string;
      email?: string;
      type: PartyType;
      source?: string;
    },
    tx: Tx,
  ): Promise<PortResult<Party>>;
  normalizePhone(raw: string): string;
}
