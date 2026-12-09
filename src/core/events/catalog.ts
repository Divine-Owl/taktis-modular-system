export const EVENT_NAMES = [
  'core.module.installed',
  'core.backup.completed',
  'core.integration.degraded',
  'core.party.merged',
  'sales.order.created',
  'sales.order.confirmed',
  'sales.order.paid',
  'sales.order.fulfilled',
  'sales.order.cancelled',
  'warehouse.stock.low',
  'warehouse.stock.adjusted',
  'warehouse.stock.received',
  'production.batch.started',
  'production.stage.changed',
  'production.batch.completed',
  'content.post.scheduled',
  'content.post.published',
  'content.post.failed',
  'crm.stage.changed',
  'crm.task.due',
  'chatbot.handoff.requested',
  'chatbot.conversation.resolved',
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

export interface EventPayloads {
  'core.module.installed': { moduleId: string; version: string };
  'core.backup.completed': { backupId: string; sizeBytes: number; path: string };
  'core.integration.degraded': { provider: string; failureCount: number; reason: string };
  'core.party.merged': { fromPartyId: string; toPartyId: string };
  'sales.order.created': { orderId: string; partyId: string; totalIdr: number };
  'sales.order.confirmed': { orderId: string; partyId: string; totalIdr: number };
  'sales.order.paid': { orderId: string; partyId: string; totalIdr: number };
  'sales.order.fulfilled': { orderId: string; partyId: string; totalIdr: number };
  'sales.order.cancelled': { orderId: string; partyId: string; totalIdr: number };
  'warehouse.stock.low': {
    productId: string;
    locationId: string;
    onHand: number;
    threshold: number;
  };
  'warehouse.stock.adjusted': { productId: string; locationId: string; delta: number; reason: string };
  'warehouse.stock.received': { productId: string; locationId: string; qty: number; refId: string };
  'production.batch.started': { batchId: string; productId: string; targetQty: number };
  'production.stage.changed': { batchId: string; fromStage: string; toStage: string };
  'production.batch.completed': { batchId: string; productId: string; outputQty: number };
  'content.post.scheduled': { postId: string; platform: string; scheduledAt: string };
  'content.post.published': { postId: string; platform: string; providerId: string; url: string | null };
  'content.post.failed': { postId: string; platform: string; reason: string; attempts: number };
  'crm.stage.changed': { partyId: string; fromStage: string; toStage: string };
  'crm.task.due': { taskId: string; partyId: string; dueAt: string };
  'chatbot.handoff.requested': { conversationId: string; partyId: string | null; channel: string };
  'chatbot.conversation.resolved': { conversationId: string; partyId: string | null };
}

export interface EventEnvelope<T extends EventName = EventName> {
  eventId: string;
  event: T;
  version: number;
  occurredAt: string;
  actorUserId: string;
  moduleId: string;
  data: EventPayloads[T];
}

export function isEventName(value: string): value is EventName {
  return (EVENT_NAMES as readonly string[]).includes(value);
}
