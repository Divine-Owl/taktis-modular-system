import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { whProducts, whStockMovements } from './schema';

export const WarehouseService = {
  listProducts() {
    return db.select().from(whProducts).all();
  },

  upsertProduct(input: {
    id?: string;
    sku: string;
    name: string;
    category: string;
    hpp: number;
    sellPrice: number;
    stock: number;
    minStock: number;
  }) {
    const id = input.id ?? `prd_${Date.now()}`;
    const existing = db.select().from(whProducts).where(eq(whProducts.sku, input.sku)).get();

    if (existing) {
      db.update(whProducts)
        .set({
          name: input.name,
          category: input.category,
          hpp: input.hpp,
          sellPrice: input.sellPrice,
          stock: input.stock,
          minStock: input.minStock,
          updatedAt: new Date(),
        })
        .where(eq(whProducts.id, existing.id))
        .run();
      return { ...existing, ...input };
    }

    const row = {
      id,
      sku: input.sku,
      name: input.name,
      category: input.category,
      hpp: input.hpp,
      sellPrice: input.sellPrice,
      stock: input.stock,
      minStock: input.minStock,
      updatedAt: new Date(),
    };
    db.insert(whProducts).values(row).run();
    return row;
  },

  async adjustStock(input: {
    sku: string;
    delta: number;
    reason: string;
    actorUserId: string;
  }) {
    return db.transaction((tx) => {
      const product = tx
        .select()
        .from(whProducts)
        .where(eq(whProducts.sku, input.sku))
        .get();

      if (!product) return null;

      const nextStock = Math.max(0, product.stock + input.delta);
      tx.update(whProducts)
        .set({ stock: nextStock, updatedAt: new Date() })
        .where(eq(whProducts.id, product.id))
        .run();

      tx.insert(whStockMovements)
        .values({
          id: `mov_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          productId: product.id,
          delta: input.delta,
          reason: input.reason,
          actorUserId: input.actorUserId,
          createdAt: new Date(),
        })
        .run();

      return { ...product, stock: nextStock };
    });
  },

  async deductStock(input: {
    sku: string;
    qty: number;
    reason: string;
    actorUserId: string;
  }) {
    return this.adjustStock({
      sku: input.sku,
      delta: -Math.abs(input.qty),
      reason: input.reason,
      actorUserId: input.actorUserId,
    });
  },
};
