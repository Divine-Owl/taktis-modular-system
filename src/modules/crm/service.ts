import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { crmCustomers, crmInteractions } from './schema';

export const CrmService = {
  listCustomers() {
    return db.select().from(crmCustomers).all();
  },

  upsertFromOrder(input: {
    phoneOrHandle: string;
    name: string;
    email?: string;
    orderTotal: number;
  }) {
    const existing = db
      .select()
      .from(crmCustomers)
      .where(eq(crmCustomers.phoneOrHandle, input.phoneOrHandle))
      .get();

    if (existing) {
      const nextOrders = existing.totalOrders + 1;
      const nextStage = nextOrders >= 2 ? 'repeat' : 'customer';
      db.update(crmCustomers)
        .set({
          totalOrders: nextOrders,
          lifetimeValue: existing.lifetimeValue + input.orderTotal,
          stage: nextStage,
          updatedAt: new Date(),
        })
        .where(eq(crmCustomers.id, existing.id))
        .run();
      return { ...existing, totalOrders: nextOrders, stage: nextStage };
    }

    const row = {
      id: `cus_${Date.now()}`,
      name: input.name,
      phoneOrHandle: input.phoneOrHandle,
      email: input.email ?? null,
      stage: 'customer',
      totalOrders: 1,
      lifetimeValue: input.orderTotal,
      updatedAt: new Date(),
    };
    db.insert(crmCustomers).values(row).run();
    return row;
  },

  logInteraction(input: {
    customerId: string;
    channel: string;
    summary: string;
    actorUserId: string;
  }) {
    const row = {
      id: `int_${Date.now()}`,
      customerId: input.customerId,
      channel: input.channel,
      summary: input.summary,
      actorUserId: input.actorUserId,
      createdAt: new Date(),
    };
    db.insert(crmInteractions).values(row).run();
    return row;
  },
};
