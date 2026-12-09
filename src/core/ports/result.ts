export type PortFailureReason = 'unavailable' | 'disabled' | 'manual_only' | 'conflict';

export type PortResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: PortFailureReason; message?: string };

export function ok<T>(data: T): PortResult<T> {
  return { ok: true, data };
}

export function fail<T>(reason: PortFailureReason, message?: string): PortResult<T> {
  return message === undefined ? { ok: false, reason } : { ok: false, reason, message };
}
