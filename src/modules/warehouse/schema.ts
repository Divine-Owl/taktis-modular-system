export interface LocationRow {
  id: string;
  name: string;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface StockLevelRow {
  location_id: string;
  product_id: string;
  on_hand: number;
  reserved: number;
  min_stock: number;
  updated_at: string;
}

export interface MovementRow {
  id: string;
  product_id: string;
  location_id: string;
  delta: number;
  reason: string;
  source_type: string;
  source_id: string;
  idempotency_key: string;
  actor_user_id: string;
  note: string | null;
  created_at: string;
}

export interface ReservationRow {
  id: string;
  ref_type: 'sales_order' | 'production_batch';
  ref_id: string;
  status: 'open' | 'consumed' | 'released';
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface ReservationLineRow {
  id: string;
  reservation_id: string;
  product_id: string;
  location_id: string;
  qty: number;
}

export interface CountRow {
  id: string;
  location_id: string;
  status: 'draft' | 'posted';
  file_sha256: string;
  started_by: string;
  created_at: string;
  posted_at: string | null;
}

export interface CountLineRow {
  id: string;
  count_id: string;
  product_id: string;
  expected_qty: number;
  counted_qty: number;
  variance: number;
  reason: string | null;
}

export interface ReceiptRow {
  id: string;
  supplier_party_id: string;
  reference: string;
  received_by: string;
  received_at: string;
  note: string | null;
  idempotency_key: string;
}

export interface ReceiptLineRow {
  id: string;
  receipt_id: string;
  product_id: string;
  qty: number;
  unit_cost: number;
}

export interface LevelChange {
  productId: string;
  locationId: string;
  before: number;
  after: number;
}

export type LevelChangeHook = (tx: import('../../core/ports/tx').Tx, change: LevelChange, now: Date) => void;

export const DEFAULT_MIN_STOCK = 5;
