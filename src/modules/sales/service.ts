import { db } from '@/core/db';
import { eventBus } from '@/core/events/event-bus';
import { salesOrders, salesOrderItems } from './schema';

export interface CreateOrderInput {
  channel: string;
  feePct: number;
  extraCost: number;
  actorUserId: string;
  items: Array<{
    sku: string;
    productName: string;
    qty: number;
    unitPrice: number;
    unitHpp: number;
  }>;
}

export const SalesService = {
  async createOrder(input: CreateOrderInput) {
    const orderId = `ord_${Date.now()}`;
    const grossTotal = input.items.reduce((s, i) => s + i.unitPrice * i.qty, 0);
    const totalHpp = input.items.reduce((s, i) => s + i.unitHpp * i.qty, 0);
    const feeAmount = Math.round(grossTotal * (input.feePct / 100));
    const netProfit = grossTotal - totalHpp - feeAmount - input.extraCost;

    db.transaction((tx) => {
      tx.insert(salesOrders)
        .values({
          id: orderId,
          channel: input.channel,
          feePct: input.feePct,
          extraCost: input.extraCost,
          grossTotal,
          feeAmount,
          netProfit,
          actorUserId: input.actorUserId,
          createdAt: new Date(),
        })
        .run();

      for (const item of input.items) {
        tx.insert(salesOrderItems)
          .values({
            id: `itm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            orderId,
            sku: item.sku,
            productName: item.productName,
            qty: item.qty,
            unitPrice: item.unitPrice,
            unitHpp: item.unitHpp,
          })
          .run();
      }
    });

    await eventBus.emit('sales.order.confirmed', {
      orderId,
      channel: input.channel,
      grossTotal,
      items: input.items.map((i) => ({ sku: i.sku, qty: i.qty })),
      actorUserId: input.actorUserId,
    });

    return { orderId, grossTotal, feeAmount, netProfit };
  },
};
