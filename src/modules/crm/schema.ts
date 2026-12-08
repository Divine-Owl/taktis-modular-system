import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const crmCustomers = sqliteTable('crm_customers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  phoneOrHandle: text('phone_or_handle').notNull().unique(),
  email: text('email'),
  stage: text('stage').notNull().default('lead'), // 'lead' | 'contacted' | 'customer' | 'repeat'
  totalOrders: integer('total_orders').notNull().default(0),
  lifetimeValue: integer('lifetime_value').notNull().default(0),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const crmInteractions = sqliteTable('crm_interactions', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull().references(() => crmCustomers.id),
  channel: text('channel').notNull(),
  summary: text('summary').notNull(),
  actorUserId: text('actor_user_id').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
