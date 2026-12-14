/**
 * Table names are the contract between the SQL migrations and the code.
 * drizzle/core/*.sql is the single source of DDL; this list is asserted
 * against it by tests/core/schema.test.ts so the two cannot drift.
 */
export const CORE_TABLE_NAMES = [
  'core_businesses',
  'core_users',
  'core_sessions',
  'core_roles',
  'core_permissions',
  'core_module_installs',
  'core_licenses',
  'core_products',
  'core_parties',
  'core_party_merges',
  'core_audit_logs',
  'core_outbox',
  'core_jobs',
  'core_files',
  'core_integrations',
  'core_messages',
  'core_webhooks_in',
  'core_webhooks_out',
  'core_api_keys',
  'core_sequences',
  'core_meta',
] as const;

export type CoreTableName = (typeof CORE_TABLE_NAMES)[number];

export const CORE_ADDON_TABLES = {
  'CR-14': ['core_ai_usage'],
  'CR-20': ['core_export_runs'],
} as const;

export const BUSINESS_ID = 'business';

export interface BusinessRow {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  currency: string;
  timezone: string;
  tax_rate_bp: number;
  receipt_header: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserRow {
  id: string;
  business_id: string;
  email: string;
  password_hash: string;
  name: string;
  role: 'owner' | 'staff';
  active: number;
  created_at: string;
  updated_at: string;
}

export interface ProductRow {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category: string | null;
  hpp_idr: number;
  price_idr: number;
  barcode: string | null;
  min_qty: number;
  pack_label: string | null;
  units_per_pack: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface SupplierPrefixRow {
  prefix: string;
  party_id: string;
  created_by: string | null;
  created_at: string;
}

export interface PartyRow {
  id: string;
  type: 'customer' | 'supplier' | 'both';
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  tags: string;
  do_not_contact: number;
  merged_into_id: string | null;
  created_at: string;
  updated_at: string;
}
