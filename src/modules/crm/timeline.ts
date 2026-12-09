import type Database from 'better-sqlite3';
import type { ConversationPort, ConversationSummary } from '../../core/ports/conversation';
import type { OrderPort, OrderSummary } from '../../core/ports/order';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { partyInteractionsAscending } from './interactions';

const PAID_STATUSES = new Set(['paid', 'fulfilled']);

export type TimelineEntry =
  | { kind: 'interaction'; id: string; at: string; channel: string; direction: string; summary: string; source: string }
  | { kind: 'order'; id: string; at: string; status: string; total: number; paid: boolean }
  | { kind: 'conversation'; id: string; at: string; channel: string; resolved: boolean; preview: string };

export interface TimelineOptions {
  orders?: OrderPort;
  conversations?: ConversationPort;
  limit?: number;
}

/**
 * CM-07: one screen per customer, merged on read. An absent Sales omits orders,
 * an absent Chatbot omits conversations, and nobody stores a merged timeline.
 */
export async function customerTimeline(
  sqlite: Database.Database,
  partyId: string,
  options: TimelineOptions = {},
): Promise<PortResult<TimelineEntry[]>> {
  const party = sqlite.prepare('SELECT id FROM core_parties WHERE id = ?').get(partyId) as
    | { id: string }
    | undefined;
  if (!party) return fail('conflict', 'party not found');

  const entries: TimelineEntry[] = partyInteractionsAscending(sqlite, partyId).map((row) => ({
    kind: 'interaction',
    id: row.id,
    at: row.occurred_at,
    channel: row.channel,
    direction: row.direction,
    summary: row.summary,
    source: row.source_module,
  }));

  if (options.orders) {
    const listed = await options.orders.listByParty(partyId, 200);
    if (!listed.ok) return listed as PortResult<never>;
    for (const order of listed.data) {
      entries.push({
        kind: 'order',
        id: order.orderId,
        at: order.createdAt,
        status: order.status,
        total: order.total,
        paid: PAID_STATUSES.has(order.status),
      });
    }
  }

  if (options.conversations) {
    const listed = await options.conversations.listByParty(partyId, 100);
    if (!listed.ok) return listed as PortResult<never>;
    for (const conversation of listed.data) {
      entries.push(conversationEntry(conversation));
    }
  }

  entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
  return ok(entries.slice(0, options.limit ?? 200));
}

function conversationEntry(conversation: ConversationSummary): TimelineEntry {
  return {
    kind: 'conversation',
    id: conversation.conversationId,
    at: conversation.lastMessageAt,
    channel: conversation.channel,
    resolved: conversation.resolved,
    preview: conversation.lastMessagePreview,
  };
}

export interface SpendSummary {
  spendIdr: number;
  orderCount: number;
  paidOrderCount: number;
}

/**
 * CM-08: computed from OrderPort when the profile opens. No cache, no nightly
 * recompute, no RFM.
 */
export async function spendAndCount(partyId: string, orders: OrderPort): Promise<PortResult<SpendSummary>> {
  const listed = await orders.listByParty(partyId, 1000);
  if (!listed.ok) return listed as PortResult<never>;
  const paid = listed.data.filter((order: OrderSummary) => PAID_STATUSES.has(order.status));
  return ok({
    spendIdr: paid.reduce((sum, order) => sum + order.total, 0),
    orderCount: listed.data.length,
    paidOrderCount: paid.length,
  });
}
