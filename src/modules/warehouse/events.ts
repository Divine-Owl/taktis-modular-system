import { eventBus } from '@/core/events/event-bus';
import { WarehouseService } from './service';

let registered = false;

export function registerWarehouseEvents(): void {
  if (registered) return;
  registered = true;

  eventBus.on('sales.order.confirmed', async ({ orderId, items, actorUserId }) => {
    for (const item of items) {
      const updated = await WarehouseService.deductStock({
        sku: item.sku,
        qty: item.qty,
        reason: `order:${orderId}`,
        actorUserId,
      });

      if (updated && updated.stock <= updated.minStock) {
        await eventBus.emit('warehouse.stock.low', {
          sku: updated.sku,
          productName: updated.name,
          currentStock: updated.stock,
          minStock: updated.minStock,
        });
      }
    }
  });

  eventBus.on('production.batch.completed', async ({ batchId, outputSku, outputQty, materialsUsed, actorUserId }) => {
    await WarehouseService.adjustStock({
      sku: outputSku,
      delta: Math.abs(outputQty),
      reason: `production_output:${batchId}`,
      actorUserId,
    });

    for (const mat of materialsUsed) {
      await WarehouseService.deductStock({
        sku: mat.sku,
        qty: mat.qty,
        reason: `production_material:${batchId}`,
        actorUserId,
      });
    }
  });
}
