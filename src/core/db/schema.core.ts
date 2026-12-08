import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const coreBusinesses = sqliteTable('core_businesses', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  currency: text('currency').notNull().default('IDR'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const coreUsers = sqliteTable('core_users', {
  id: text('id').primaryKey(),
  businessId: text('business_id').notNull().references(() => coreBusinesses.id),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('owner'), // 'owner' | 'staff'
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const coreAuditLogs = sqliteTable('core_audit_logs', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').notNull(),
  moduleId: text('module_id').notNull(),
  action: text('action').notNull(),
  metadataJson: text('metadata_json'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});

export const coreWebhooks = sqliteTable('core_webhooks', {
  id: text('id').primaryKey(),
  event: text('event').notNull(), // e.g. 'warehouse.stock.low', 'chatbot.handoff.requested'
  targetUrl: text('target_url').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
