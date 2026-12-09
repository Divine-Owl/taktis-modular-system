import type { AiPort } from './ai';
import type { ConversationPort } from './conversation';
import type { LocationPort } from './location';
import type { MessagingPort } from './messaging';
import type { NotificationPort } from './notification';
import type { OrderPort } from './order';
import type { PaymentPort } from './payment';
import type { StockPort } from './stock';
import { fail, ok } from './result';

/**
 * Bindings used when a provider module or adapter is absent. Every reason here
 * is the one documented in docs/02-integrations.md section 2.
 */
export function createNullAdapters() {
  const stock: StockPort = {
    async getAvailability() {
      return fail('unavailable', 'warehouse is not installed');
    },
    reserve() {
      return fail('unavailable', 'warehouse is not installed');
    },
    release() {
      return fail('unavailable', 'warehouse is not installed');
    },
    consume() {
      return fail('unavailable', 'warehouse is not installed');
    },
    receive() {
      return fail('unavailable', 'warehouse is not installed');
    },
  };

  const location: LocationPort = {
    async default() {
      return fail('unavailable', 'warehouse is not installed');
    },
    async list() {
      return fail('unavailable', 'warehouse is not installed');
    },
  };

  const order: OrderPort = {
    async getStatus() {
      return fail('unavailable', 'sales is not installed');
    },
    async listByParty() {
      return fail('unavailable', 'sales is not installed');
    },
  };

  const conversation: ConversationPort = {
    async listByParty() {
      return fail('unavailable', 'chatbot is not installed');
    },
    async transcriptLink() {
      return fail('unavailable', 'chatbot is not installed');
    },
  };

  const payment: PaymentPort = {
    createCharge() {
      return fail('manual_only', 'the manual transfer adapter has no charge API');
    },
    async verifyCallback() {
      return fail('manual_only', 'the manual transfer adapter has no callback');
    },
    refund() {
      return fail('manual_only', 'the manual transfer adapter has no refund API');
    },
  };

  const ai: AiPort = {
    async complete() {
      return fail('disabled', 'ai gateway is disabled');
    },
  };

  const notification: NotificationPort = {
    alert() {
      return ok({ sent: false });
    },
  };

  const messaging: MessagingPort = {
    sendText() {
      return fail('unavailable', 'no transport configured');
    },
    sendTemplate() {
      return fail('unavailable', 'no transport configured');
    },
    sendMedia() {
      return fail('unavailable', 'no transport configured');
    },
    async status() {
      return fail('unavailable', 'no transport configured');
    },
  };

  return { stock, location, order, conversation, payment, ai, notification, messaging };
}
