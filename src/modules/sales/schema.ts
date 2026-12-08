import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const salesOrders = sqliteTable('sales_orders', {
  id: text('id').primaryKey(),
  channel: text('channel').notNull(),
  feePct: real('fee_pct').notNull().default(0),
  extraCost: integer('extra_cost').notNull().default(0),
  grossTotal: integer('gross_total').notNull(),
  feeAmount: integer('fee_amount').notNull(),
  netProfit: integer('net_profit').notNull(),
  actorUserId: text('actor_user_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const salesOrderItems = sqliteTable('sales_order_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id').notNull().references(() => salesOrders.id),
  sku: text('sku').notNull(),
  productName: text('product_name').notNull(),
  qty: integer('qty').notNull(),
  unitPrice: integer('unit_price').notNull(),
  unitHpp: integer('unit_hpp').notNull(),
});
