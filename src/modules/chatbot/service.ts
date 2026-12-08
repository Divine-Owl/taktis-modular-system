import { eq } from 'drizzle-orm';
import { db } from '@/core/db';
import { eventBus } from '@/core/events/event-bus';
import { botFaqs, botConversations, botMessages } from './schema';

export const ChatbotService = {
  listFaqs() {
    return db.select().from(botFaqs).all();
  },

  addFaq(input: { questionPattern: string; answerText: string }) {
    const row = {
      id: `faq_${Date.now()}`,
      questionPattern: input.questionPattern,
      answerText: input.answerText,
      isActive: true,
      updatedAt: new Date(),
    };
    db.insert(botFaqs).values(row).run();
    return row;
  },

  async handleInboundMessage(input: {
    channel: string;
    customerHandle: string;
    body: string;
  }) {
    const convId = `cnv_${input.channel}_${input.customerHandle}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const existing = db.select().from(botConversations).where(eq(botConversations.id, convId)).get();

    if (!existing) {
      db.insert(botConversations)
        .values({
          id: convId,
          channel: input.channel,
          customerHandle: input.customerHandle,
          status: 'bot',
          updatedAt: new Date(),
        })
        .run();
    }

    db.insert(botMessages)
      .values({
        id: `msg_${Date.now()}`,
        conversationId: convId,
        sender: 'customer',
        body: input.body,
        createdAt: new Date(),
      })
      .run();

    const lower = input.body.toLowerCase();
    const faqs = db.select().from(botFaqs).all().filter((f) => f.isActive);
    const match = faqs.find((f) => lower.includes(f.questionPattern.toLowerCase()));

    if (match) {
      db.insert(botMessages)
        .values({
          id: `msg_${Date.now() + 1}`,
          conversationId: convId,
          sender: 'bot',
          body: match.answerText,
          createdAt: new Date(),
        })
        .run();
      return { conversationId: convId, reply: match.answerText, handoff: false };
    }

    db.update(botConversations)
      .set({ status: 'needs_human', updatedAt: new Date() })
      .where(eq(botConversations.id, convId))
      .run();

    await eventBus.emit('chatbot.handoff.requested', {
      conversationId: convId,
      channel: input.channel,
      customerHandle: input.customerHandle,
      summary: input.body.slice(0, 140),
    });

    return { conversationId: convId, reply: null, handoff: true };
  },
};
