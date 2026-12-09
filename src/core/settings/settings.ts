import type Database from 'better-sqlite3';
import { z } from 'zod';
import { BUSINESS_ID, type BusinessRow } from '../db/schema/core';
import { withTx } from '../db/tx';

export const settingsSchema = z.object({
  name: z.string().min(1).max(120),
  address: z.string().max(500).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  timezone: z.string().min(1).max(60),
  currency: z.literal('IDR'),
  taxRateBp: z.number().int().min(0).max(10000),
  receiptHeader: z.string().max(500).nullable().optional(),
});

export type SettingsInput = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: SettingsInput = {
  name: 'Usaha Saya',
  address: null,
  phone: null,
  timezone: 'Asia/Jakarta',
  currency: 'IDR',
  taxRateBp: 0,
  receiptHeader: null,
};

export function ensureSettings(sqlite: Database.Database, now = new Date()): BusinessRow {
  const existing = sqlite.prepare('SELECT * FROM core_businesses WHERE id = ?').get(BUSINESS_ID) as BusinessRow | undefined;
  if (existing) return existing;

  const ts = now.toISOString();
  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `INSERT INTO core_businesses (id, name, address, phone, currency, timezone, tax_rate_bp, receipt_header, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        BUSINESS_ID,
        DEFAULT_SETTINGS.name,
        DEFAULT_SETTINGS.address,
        DEFAULT_SETTINGS.phone,
        DEFAULT_SETTINGS.currency,
        DEFAULT_SETTINGS.timezone,
        DEFAULT_SETTINGS.taxRateBp,
        DEFAULT_SETTINGS.receiptHeader,
        ts,
        ts,
      );
  });
  return sqlite.prepare('SELECT * FROM core_businesses WHERE id = ?').get(BUSINESS_ID) as BusinessRow;
}

export function getSettings(sqlite: Database.Database): BusinessRow {
  return ensureSettings(sqlite);
}

export function updateSettings(sqlite: Database.Database, patch: Partial<SettingsInput>, now = new Date()): BusinessRow {
  const current = getSettings(sqlite);
  const merged = settingsSchema.parse({
    name: patch.name ?? current.name,
    address: patch.address === undefined ? current.address : patch.address,
    phone: patch.phone === undefined ? current.phone : patch.phone,
    timezone: patch.timezone ?? current.timezone,
    currency: 'IDR',
    taxRateBp: patch.taxRateBp ?? current.tax_rate_bp,
    receiptHeader: patch.receiptHeader === undefined ? current.receipt_header : patch.receiptHeader,
  });

  withTx(sqlite, (tx) => {
    tx.sqlite
      .prepare(
        `UPDATE core_businesses
         SET name = ?, address = ?, phone = ?, timezone = ?, tax_rate_bp = ?, receipt_header = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        merged.name,
        merged.address ?? null,
        merged.phone ?? null,
        merged.timezone,
        merged.taxRateBp,
        merged.receiptHeader ?? null,
        now.toISOString(),
        BUSINESS_ID,
      );
  });
  return getSettings(sqlite);
}
