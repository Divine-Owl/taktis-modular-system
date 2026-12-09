import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';
import { activeBatchCount, overdueBatchCount } from './yield';

const staticSummary = 'BOM, batch, dan tahap produksi.';

export function productionCardSummary(sqlite: Database.Database): string {
  return `${activeBatchCount(sqlite)} batch aktif · ${overdueBatchCount(sqlite)} terlambat`;
}

export const manifest: ModuleManifest = {
  id: 'production',
  name: 'Produksi & Perakitan',
  version: '0.1.0',
  schemaVersion: 3,
  builtForCore: '^0.1',
  requires: [
    { id: 'core', range: '^0.1' },
    { id: 'warehouse', range: '^0.1' },
  ],
  enhances: ['sales'],
  permissions: [{ key: 'production.write', label: 'Kelola BOM, batch, dan tahap' }],
  navItems: MODULE_NAV.production.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Produksi',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return productionCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [],
  eventsProduced: ['production.batch.started', 'production.stage.changed', 'production.batch.completed'],
  eventsConsumed: [],
  portsProvided: [],
  portsConsumed: ['CatalogPort', 'StockPort', 'NumberingPort', 'AuditPort'],
  migrations: [
    { file: '0001_init.sql' },
    { file: '0002_start.sql' },
    { file: '0003_costing.sql' },
  ],
};
