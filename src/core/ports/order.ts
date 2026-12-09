import type { PortResult } from './result';

export interface OrderStatus {
  status: string;
  paid: boolean;
  fulfilled: boolean;
  total: number;
  updatedAt: string;
}

export interface OrderSummary {
  orderId: string;
  status: string;
  total: number;
  createdAt: string;
}

export interface OrderPort {
  getStatus(orderId: string): Promise<PortResult<OrderStatus>>;
  listByParty(partyId: string, limit: number): Promise<PortResult<OrderSummary[]>>;
}
