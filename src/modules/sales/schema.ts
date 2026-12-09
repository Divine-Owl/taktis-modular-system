export type ChannelType = 'offline' | 'marketplace' | 'whatsapp' | 'other';
export type OrderStatus = 'draft' | 'confirmed' | 'paid' | 'fulfilled' | 'cancelled';
export type PaymentMethod = 'transfer' | 'cash' | 'gateway';

export interface ChannelRow {
  id: string;
  name: string;
  type: ChannelType;
  fee_percent_bp: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface OrderRow {
  id: string;
  number: string;
  party_id: string;
  channel_id: string | null;
  status: OrderStatus;
  subtotal_idr: number;
  discount_idr: number;
  fee_idr: number;
  hpp_idr: number;
  total_idr: number;
  net_profit_idr: number;
  source: string;
  stock_verified: number;
  location_id: string | null;
  reservation_id: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  paid_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  sku_snapshot: string;
  name_snapshot: string;
  qty: number;
  unit_price_idr: number;
  unit_hpp_idr: number;
  discount_idr: number;
  line_total_idr: number;
  price_overridden: number;
}

export interface PaymentRow {
  id: string;
  order_id: string;
  method: PaymentMethod;
  amount_idr: number;
  proof_file_id: string | null;
  gateway_ref: string | null;
  paid_at: string;
  recorded_by: string;
  created_at: string;
}

export interface ShipmentRow {
  id: string;
  order_id: string;
  courier: string;
  tracking_number: string;
  shipped_at: string | null;
  updated_at: string;
}
