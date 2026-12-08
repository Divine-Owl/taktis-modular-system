import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { eventBus } from '@/core/events/event-bus';
import { prodBatches, prodStageLogs } from './schema';

export type ProductionStage = 'queued' | 'in_progress' | 'qc' | 'completed';

export const ProductionService = {
  listBatches() {
    return db.select().from(prodBatches).all();
  },

  createBatch(input: {
    batchCode: string;
    outputSku: string;
    targetQty: number;
    materialsUsed?: Array<{ sku: string; qty: number }>;
    assignee?: string;
  }) {
    const id = `bat_${Date.now()}`;
    const row = {
      id,
      batchCode: input.batchCode,
      outputSku: input.outputSku,
      targetQty: input.targetQty,
      materialsJson: JSON.stringify(input.materialsUsed ?? []),
      stage: 'queued',
      assignee: input.assignee ?? null,
      createdAt: new Date(),
      completedAt: null,
    };
    db.insert(prodBatches).values(row).run();
    return row;
  },

  async advanceStage(input: {
    batchId: string;
    toStage: ProductionStage;
    actorUserId: string;
    notes?: string;
  }) {
    const batch = db.select().from(prodBatches).where(eq(prodBatches.id, input.batchId)).get();
    if (!batch) return null;

    const isCompleted = input.toStage === 'completed';
    db.transaction((tx) => {
      tx.update(prodBatches)
        .set({
          stage: input.toStage,
          completedAt: isCompleted ? new Date() : null,
        })
        .where(eq(prodBatches.id, batch.id))
        .run();

      tx.insert(prodStageLogs)
        .values({
          id: `plg_${Date.now()}`,
          batchId: batch.id,
          fromStage: batch.stage,
          toStage: input.toStage,
          actorUserId: input.actorUserId,
          notes: input.notes ?? null,
          createdAt: new Date(),
        })
        .run();
    });

    if (isCompleted && batch.stage !== 'completed') {
      const materialsUsed = JSON.parse(batch.materialsJson) as Array<{ sku: string; qty: number }>;
      await eventBus.emit('production.batch.completed', {
        batchId: batch.id,
        outputSku: batch.outputSku,
        outputQty: batch.targetQty,
        materialsUsed,
        actorUserId: input.actorUserId,
      });
    }

    return { ...batch, stage: input.toStage };
  },
};
