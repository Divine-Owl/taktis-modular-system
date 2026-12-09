import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';
import { stockValuation, totalValue } from './reports';

export function warehouseCardSummary(sqlite: Database.Database): string {
  const rows = stockValuation(sqlite);
  const units = rows.reduce((sum, row) => sum + row.on_hand, 0);
  const lowRows = sqlite
    .prepare('SELECT COUNT(*) AS n FROM wh_stock_levels WHERE on_hand - reserved < min_stock')
    .get() as { n: number } | undefined;
  const lowCount = lowRows?.n ?? 0;
  return `${units} unit · Rp${totalValue(rows).toLocaleString('id-ID')} · ${lowCount} stok rendah`;
}

const staticSummary = 'Stok, pergerakan, dan penerimaan barang.';

export const manifest: ModuleManifest = {
  id: 'warehouse',
  name: 'Gudang & Stok',
  version: '0.1.0',
  schemaVersion: 2,
  builtForCore: '^0.1',
  requires: [{ id: 'core', range: '^0.1' }],
  enhances: ['sales', 'chatbot'],
  permissions: [{ key: 'warehouse.write', label: 'Tulis stok dan penerimaan' }],
  navItems: MODULE_NAV.warehouse.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Gudang',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return warehouseCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [],
  eventsProduced: ['warehouse.stock.low', 'warehouse.stock.adjusted', 'warehouse.stock.received'],
  eventsConsumed: [],
  portsProvided: ['StockPort', 'LocationPort', 'PartyMergePort'],
  portsConsumed: ['CatalogPort', 'PartyPort'],
  migrations: [{ file: '0001_init.sql' }, { file: '0002_opening_imports.sql' }],
};
