import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

export const botFaqs = sqliteTable('bot_faqs', {
  id: text('id').primaryKey(),
  questionPattern: text('question_pattern').notNull(),
  answerText: text('answer_text').notNull(),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const botConversations = sqliteTable('bot_conversations', {
  id: text('id').primaryKey(),
  channel: text('channel').notNull(), // 'whatsapp' | 'telegram' | 'web'
  customerHandle: text('customer_handle').notNull(),
  status: text('status').notNull().default('bot'), // 'bot' | 'needs_human' | 'resolved'
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const botMessages = sqliteTable('bot_messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => botConversations.id),
  sender: text('sender').notNull(), // 'customer' | 'bot' | 'agent'
  body: text('body').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
});
