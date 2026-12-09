import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { coreWebhooks } from '@/core/db/schema.core';
import { eventBus, TaktisEventMap } from '@/core/events/event-bus';

let registered = false;

async function postToUrl(url: string, event: string, payload: unknown): Promise<void> {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, timestamp: new Date().toISOString(), payload }),
    });
  } catch (err) {
    console.error(`[TAKTIS Core] Webhook delivery failed for ${event}:`, err);
  }
}

async function dispatchEvent<K extends keyof TaktisEventMap>(
  event: K,
  payload: TaktisEventMap[K]
): Promise<void> {
  const defaultUrl = process.env.TAKTIS_WEBHOOK_URL?.trim();
  if (defaultUrl) {
    await postToUrl(defaultUrl, event, payload);
  }

  const hooks = db
    .select()
    .from(coreWebhooks)
    .where(eq(coreWebhooks.event, event))
    .all()
    .filter((h) => h.isActive);

  for (const hook of hooks) {
    await postToUrl(hook.targetUrl, event, payload);
  }
}

export function registerCoreWebhooks(): void {
  if (registered) return;
  registered = true;

  eventBus.on('warehouse.stock.low', (payload) => dispatchEvent('warehouse.stock.low', payload));
  eventBus.on('sales.order.confirmed', (payload) => dispatchEvent('sales.order.confirmed', payload));
  eventBus.on('production.batch.completed', (payload) => dispatchEvent('production.batch.completed', payload));
  eventBus.on('content.post.scheduled', (payload) => dispatchEvent('content.post.scheduled', payload));
  eventBus.on('chatbot.handoff.requested', (payload) => dispatchEvent('chatbot.handoff.requested', payload));
}
