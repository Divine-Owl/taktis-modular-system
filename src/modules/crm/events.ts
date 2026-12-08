import { eventBus } from '@/core/events/event-bus';
import { CrmService } from './service';

let registered = false;

export function registerCrmEvents(): void {
  if (registered) return;
  registered = true;

  eventBus.on('sales.order.completed', ({ customerEmail, customerName, channel, grossTotal }) => {
    const handle = customerEmail || customerName;
    if (!handle) return;

    CrmService.upsertFromOrder({
      phoneOrHandle: handle,
      name: customerName ?? handle,
      email: customerEmail,
      orderTotal: grossTotal,
    });
  });
}
