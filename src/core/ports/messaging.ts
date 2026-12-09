import type { PortResult } from './result';
import type { Tx } from './tx';

export type DeliveryStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';

export interface MessagingPort {
  sendText(
    input: { to: string; body: string; idempotencyKey: string },
    tx: Tx,
  ): Promise<PortResult<{ messageId: string }>>;
  sendTemplate(
    input: { to: string; template: string; variables: Record<string, string>; idempotencyKey: string },
    tx: Tx,
  ): Promise<PortResult<{ messageId: string }>>;
  sendMedia(
    input: { to: string; mediaId: string; caption?: string; idempotencyKey: string },
    tx: Tx,
  ): Promise<PortResult<{ messageId: string }>>;
  status(messageId: string): Promise<PortResult<{ status: DeliveryStatus; reason?: string }>>;
}
