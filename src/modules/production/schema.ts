import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const prodBatches = sqliteTable('prod_batches', {
  id: text('id').primaryKey(),
  batchCode: text('batch_code').notNull().unique(),
  outputSku: text('output_sku').notNull(),
  targetQty: integer('target_qty').notNull(),
  materialsJson: text('materials_json').notNull().default('[]'), // Array<{ sku, qty }>
  stage: text('stage').notNull().default('queued'), // 'queued' | 'in_progress' | 'qc' | 'completed'
  assignee: text('assignee'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
});

export const prodStageLogs = sqliteTable('prod_stage_logs', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull().references(() => prodBatches.id),
  fromStage: text('from_stage').notNull(),
  toStage: text('to_stage').notNull(),
  actorUserId: text('actor_user_id').notNull(),
  notes: text('notes'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
