import type { PortResult } from './result';

export interface ConversationSummary {
  conversationId: string;
  channel: string;
  resolved: boolean;
  lastMessageAt: string;
  lastMessagePreview: string;
}

export interface ConversationPort {
  listByParty(partyId: string, limit: number): Promise<PortResult<ConversationSummary[]>>;
  transcriptLink(conversationId: string): Promise<PortResult<{ url: string }>>;
}
