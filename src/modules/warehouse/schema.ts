import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const whProducts = sqliteTable('wh_products', {
  id: text('id').primaryKey(),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  hpp: integer('hpp').notNull(),
  sellPrice: integer('sell_price').notNull(),
  stock: integer('stock').notNull().default(0),
  minStock: integer('min_stock').notNull().default(5),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const whStockMovements = sqliteTable('wh_stock_movements', {
  id: text('id').primaryKey(),
  productId: text('product_id').notNull().references(() => whProducts.id),
  delta: integer('delta').notNull(),
  reason: text('reason').notNull(),
  actorUserId: text('actor_user_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
