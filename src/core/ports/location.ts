import type { PortResult } from './result';

export interface StockLocation {
  locationId: string;
  name: string;
  active: boolean;
}

export interface LocationPort {
  default(): Promise<PortResult<{ locationId: string; name: string }>>;
  list(): Promise<PortResult<StockLocation[]>>;
}
