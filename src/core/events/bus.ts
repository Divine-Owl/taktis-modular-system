import type { EventEnvelope, EventName, EventPayloads } from './catalog';

export type EventHandler<T extends EventName> = (event: EventEnvelope<T>) => void | Promise<void>;

export interface EventBus {
  on<T extends EventName>(event: T, handler: EventHandler<T>): () => void;
  emit<T extends EventName>(envelope: EventEnvelope<T>): Promise<void>;
  handlerCount(event: EventName): number;
}

/**
 * In-process bus. Callers emit after the transaction commits, never inside it:
 * a handler that reads the database must see the write, and a handler that
 * throws must not roll it back.
 */
export function createEventBus(): EventBus {
  const handlers = new Map<EventName, Set<EventHandler<EventName>>>();

  return {
    on(event, handler) {
      const set = handlers.get(event) ?? new Set<EventHandler<EventName>>();
      set.add(handler as EventHandler<EventName>);
      handlers.set(event, set);
      return () => {
        set.delete(handler as EventHandler<EventName>);
      };
    },
    async emit(envelope) {
      const set = handlers.get(envelope.event);
      if (!set) return;
      for (const handler of [...set]) {
        await handler(envelope as EventEnvelope<EventName>);
      }
    },
    handlerCount(event) {
      return handlers.get(event)?.size ?? 0;
    },
  };
}

/** Builds a valid envelope; the caller supplies the ids and the clock. */
export function makeEnvelope<T extends EventName>(input: {
  event: T;
  data: EventPayloads[T];
  moduleId: string;
  actorUserId?: string;
  eventId: string;
  occurredAt?: string;
  version?: number;
}): EventEnvelope<T> {
  return {
    eventId: input.eventId,
    event: input.event,
    version: input.version ?? 1,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    actorUserId: input.actorUserId ?? 'system',
    moduleId: input.moduleId,
    data: input.data,
  };
}
