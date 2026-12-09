import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';

/** Today in the business timezone is not available here, so use the UTC day. */
export function salesCardSummary(sqlite: Database.Database, now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  const today = sqlite
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_idr), 0) AS revenue
       FROM sales_orders
       WHERE status IN ('paid', 'fulfilled') AND paid_at IS NOT NULL AND substr(paid_at, 1, 10) = ?`,
    )
    .get(day) as { n: number; revenue: number } | undefined;
  const unpaid = sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM sales_orders o
       WHERE o.status IN ('draft', 'confirmed')
         AND (SELECT COALESCE(SUM(p.amount_idr), 0) FROM sales_payments p WHERE p.order_id = o.id) < o.total_idr`,
    )
    .get() as { n: number } | undefined;
  return `Rp${(today?.revenue ?? 0).toLocaleString('id-ID')} hari ini · ${unpaid?.n ?? 0} belum lunas`;
}

const staticSummary = 'Pesanan, pembayaran, dan margin.';

export const manifest: ModuleManifest = {
  id: 'sales',
  name: '04 Sales & Orders',
  version: '0.1.0',
  schemaVersion: 6,
  builtForCore: '^0.1',
  requires: [{ id: 'core', range: '^0.1' }],
  enhances: ['warehouse', 'crm', 'chatbot'],
  permissions: [
    { key: 'sales.write', label: 'Buat dan ubah pesanan' },
    { key: 'sales.price_override', label: 'Ubah harga di luar katalog' },
  ],
  navItems: MODULE_NAV.sales.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Penjualan',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return salesCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [],
  eventsProduced: [
    'sales.order.created',
    'sales.order.confirmed',
    'sales.order.paid',
    'sales.order.fulfilled',
    'sales.order.cancelled',
  ],
  eventsConsumed: [],
  portsProvided: ['OrderPort', 'PartyMergePort'],
  portsConsumed: [
    'CatalogPort',
    'PartyPort',
    'StockPort',
    'PaymentPort',
    'MessagingPort',
    'NumberingPort',
    'FilePort',
  ],
  migrations: [
    { file: '0001_init.sql' },
    { file: '0002_invoices.sql' },
    { file: '0003_returns.sql' },
    { file: '0004_gateway.sql' },
    { file: '0005_marketplace.sql' },
    { file: '0006_list_indexes.sql' },
  ],
};
