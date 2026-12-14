export const CHANNELS = ['whatsapp'] as const;
export type ChannelName = (typeof CHANNELS)[number];

export const CONVERSATION_STATUSES = ['bot', 'needs_human', 'resolved'] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export const MESSAGE_DIRECTIONS = ['inbound', 'outbound'] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

export const SENDER_TYPES = ['customer', 'bot', 'agent', 'system'] as const;
export type SenderType = (typeof SENDER_TYPES)[number];

export const MESSAGE_STATUSES = ['received', 'queued', 'sent', 'delivered', 'read', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const UNKNOWN_STATUSES = ['open', 'converted', 'dismissed'] as const;
export type UnknownStatus = (typeof UNKNOWN_STATUSES)[number];

export interface ChannelRow {
  id: string;
  channel: ChannelName;
  account_ref: string;
  status: 'active' | 'disabled';
  webhook_secret_ref: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationRow {
  id: string;
  channel_id: string;
  party_id: string | null;
  customer_handle: string;
  status: ConversationStatus;
  assigned_user_id: string | null;
  last_message_at: string | null;
  service_window_ends_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  direction: MessageDirection;
  sender_type: SenderType;
  body: string;
  provider_message_id: string | null;
  core_message_id?: string | null;
  status: MessageStatus;
  source: string;
  created_at: string;
}

export interface FaqRow {
  id: string;
  question_pattern: string;
  answer_text: string;
  tags: string;
  active: number;
  hit_count: number;
  created_at: string;
  updated_at: string;
}

export interface CannedReplyRow {
  id: string;
  shortcut: string;
  body: string;
  tags: string;
  created_at: string;
  updated_at: string;
}

export interface UnknownQuestionRow {
  id: string;
  conversation_id: string | null;
  question: string;
  normalized: string;
  count: number;
  status: UnknownStatus;
  faq_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
}
