export const STAGES = ['lead', 'contacted', 'customer', 'repeat', 'churned'] as const;
export type Stage = (typeof STAGES)[number];

export const CHANNELS = ['whatsapp', 'email', 'phone', 'instagram', 'telegram', 'in_person', 'other'] as const;
export type Channel = (typeof CHANNELS)[number];

export type Direction = 'inbound' | 'outbound';
export type TaskStatus = 'open' | 'done' | 'cancelled';
export type MergeStatus = 'pending' | 'merged' | 'cancelled';

export interface ProfileRow {
  id: string;
  party_id: string;
  stage: Stage;
  source: string;
  notes: string;
  birthday: string | null;
  last_contact_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileView extends ProfileRow {
  name: string;
  phone: string | null;
  email: string | null;
  tags: string[];
  do_not_contact: boolean;
}

export interface InteractionRow {
  id: string;
  party_id: string;
  channel: Channel;
  direction: Direction;
  summary: string;
  source_module: string;
  source_id: string;
  actor_user_id: string;
  occurred_at: string;
  created_at: string;
}

export interface MergeCandidateRow {
  id: string;
  party_a_id: string;
  party_b_id: string;
  normalized_phone: string;
  status: MergeStatus;
  requested_by: string;
  created_at: string;
  resolved_at: string | null;
}

export interface TaskRow {
  id: string;
  party_id: string;
  title: string;
  due_at: string;
  assignee_user_id: string;
  status: TaskStatus;
  source: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface StageMoveRow {
  id: string;
  profile_id: string;
  party_id: string;
  from_stage: Stage;
  to_stage: Stage;
  reason: string;
  actor_user_id: string;
  created_at: string;
}
