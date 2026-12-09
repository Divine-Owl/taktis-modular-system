import { randomUUID } from 'node:crypto';

export function uuid(): string {
  return randomUUID();
}

export function isoNow(): string {
  return new Date().toISOString();
}

export function isoAt(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

export function insertBusiness(sqlite: { prepare(sql: string): { run(...args: unknown[]): unknown } }, id = uuid()): string {
  sqlite
    .prepare('INSERT INTO test_businesses (id, name, created_at) VALUES (?, ?, ?)')
    .run(id, 'Toko Uji', isoNow());
  return id;
}
