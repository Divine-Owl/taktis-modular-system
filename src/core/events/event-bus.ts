export interface TaktisEventMap {
  'sales.order.confirmed': {
    orderId: string;
    channel: string;
    customerEmail?: string;
    customerName?: string;
    grossTotal: number;
    items: Array<{ sku: string; qty: number }>;
    actorUserId: string;
  };
  'warehouse.stock.low': {
    sku: string;
    productName: string;
    currentStock: number;
    minStock: number;
  };
  'production.batch.completed': {
    batchId: string;
    outputSku: string;
    outputQty: number;
    materialsUsed: Array<{ sku: string; qty: number }>;
    actorUserId: string;
  };
  'content.post.scheduled': {
    postId: string;
    platform: string;
    title: string;
    scheduledFor: string;
  };
  'chatbot.handoff.requested': {
    conversationId: string;
    channel: string;
    customerHandle: string;
    summary: string;
  };
}

type EventKey = keyof TaktisEventMap;
type EventHandler<K extends EventKey> = (payload: TaktisEventMap[K]) => Promise<void> | void;

class TypedEventBus {
  private listeners = new Map<EventKey, Set<EventHandler<any>>>();

  on<K extends EventKey>(event: K, handler: EventHandler<K>): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(handler);
    return () => this.listeners.get(event)?.delete(handler);
  }

  async emit<K extends EventKey>(event: K, payload: TaktisEventMap[K]): Promise<void> {
    const handlers = this.listeners.get(event);
    if (!handlers || handlers.size === 0) return;

    for (const handler of handlers) {
      await handler(payload);
    }
  }
}

const globalForBus = globalThis as unknown as { taktisBus?: TypedEventBus };
export const eventBus = globalForBus.taktisBus ?? new TypedEventBus();
if (process.env.NODE_ENV !== 'production') globalForBus.taktisBus = eventBus;
