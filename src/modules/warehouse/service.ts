import { eq, sql } from 'drizzle-orm';
import { db } from '@/core/db';
import { whProducts, whStockMovements } from './schema';

export const WarehouseService = {
  async deductStock(input: {
    sku: string;
    qty: number;
    reason: string;
    actorUserId: string;
  }) {
    return db.transaction((tx) => {
      const [product] = tx
        .select()
        .from(whProducts)
        .where(eq(whProducts.sku, input.sku))
        .all();

      if (!product) return null;

      const nextStock = Math.max(0, product.stock - input.qty);
      tx.update(whProducts)
        .set({ stock: nextStock, updatedAt: new Date() })
        .where(eq(whProducts.id, product.id))
        .run();

      tx.insert(whStockMovements)
        .values({
          id: `mov_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          productId: product.id,
          delta: -Math.abs(input.qty),
          reason: input.reason,
          actorUserId: input.actorUserId,
          createdAt: new Date(),
        })
        .run();

      return { ...product, stock: nextStock };
    });
  },
};
