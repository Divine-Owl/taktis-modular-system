export type Stage = 'queued' | 'in_progress' | 'qc' | 'completed' | 'cancelled';

export interface BomRow {
  id: string;
  product_id: string;
  active: number;
  yield_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface BomLineRow {
  id: string;
  bom_id: string;
  component_product_id: string;
  qty: number;
  scrap_bp: number;
  unit: string;
}

export interface BatchRow {
  id: string;
  code: string;
  product_id: string;
  bom_id: string;
  target_qty: number;
  actual_qty: number | null;
  stage: Stage;
  assignee_user_id: string | null;
  due_date: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  location_id: string | null;
  reservation_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  /** Present only when the PR-06 costing migration has run. */
  cost_idr?: number | null;
  costed_at?: string | null;
}

export interface BatchMaterialRow {
  id: string;
  batch_id: string;
  component_product_id: string;
  planned_qty: number;
  reserved_qty: number;
  consumed_qty: number;
}

export interface StageLogRow {
  id: string;
  batch_id: string;
  from_stage: Stage | null;
  to_stage: Stage;
  actor_user_id: string;
  note: string | null;
  created_at: string;
}
