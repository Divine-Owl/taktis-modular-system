import type Database from 'better-sqlite3';
import { getMessage, markMessageFailed } from './messaging';

export interface WhatsAppOutbound {
  to: string;
  body: string | null;
}

export interface WhatsAppSendResult {
  providerMessageId: string;
}

export interface WhatsAppTransport {
  send(message: WhatsAppOutbound): Promise<WhatsAppSendResult> | WhatsAppSendResult;
}

export interface MessagingPayload {
  messageId: string;
}

/** Outbox deliver function: sends one queued message and records the provider id. */
export function createWhatsAppDeliver(sqlite: Database.Database, transport: WhatsAppTransport) {
  return async (envelope: { event: string; data: unknown }): Promise<void> => {
    if (envelope.event !== 'messaging.send') return;
    const { messageId } = envelope.data as MessagingPayload;
    const message = getMessage(sqlite, messageId);
    if (!message) throw new Error(`message ${messageId} not found`);
    if (message.status === 'sent' || message.status === 'delivered' || message.status === 'read') return;

    const result = await transport.send({ to: message.to_address, body: message.body });
    const clash = sqlite
      .prepare('SELECT id FROM core_messages WHERE channel = ? AND provider_message_id = ? AND id <> ?')
      .get(message.channel, result.providerMessageId, messageId) as { id: string } | undefined;
    if (clash) {
      markMessageFailed(sqlite, messageId, 'duplicate provider message id');
      return;
    }

    sqlite
      .prepare("UPDATE core_messages SET provider_message_id = ?, status = 'sent', error = NULL, updated_at = ? WHERE id = ?")
      .run(result.providerMessageId, new Date().toISOString(), messageId);
  };
}
