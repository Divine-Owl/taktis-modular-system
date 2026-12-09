import type { ModuleId } from '../manifest/types';
import { can, type Permission, type Role } from '../auth/permissions';

export interface NavEntry {
  moduleId: ModuleId;
  key: string;
  label: string;
  href: string;
  permission?: Permission;
}

/**
 * Source of module nav until manifests land at P1.13. Manifests import this
 * table rather than duplicating it.
 */
export const MODULE_NAV: Record<ModuleId, NavEntry[]> = {
  warehouse: [
    { moduleId: 'warehouse', key: 'warehouse.stock', label: 'Stok', href: '/warehouse', permission: 'warehouse.write' },
    { moduleId: 'warehouse', key: 'warehouse.receipts', label: 'Barang Masuk', href: '/warehouse/receipts', permission: 'warehouse.write' },
  ],
  production: [
    { moduleId: 'production', key: 'production.batches', label: 'Produksi', href: '/production', permission: 'production.write' },
  ],
  sales: [
    { moduleId: 'sales', key: 'sales.orders', label: 'Penjualan', href: '/sales', permission: 'sales.write' },
  ],
  content: [
    { moduleId: 'content', key: 'content.posts', label: 'Konten', href: '/content', permission: 'content.write' },
  ],
  crm: [{ moduleId: 'crm', key: 'crm.customers', label: 'Pelanggan', href: '/crm', permission: 'crm.write' }],
  chatbot: [
    { moduleId: 'chatbot', key: 'chatbot.inbox', label: 'Chatbot', href: '/chatbot', permission: 'chatbot.reply' },
  ],
};

export function visibleNav(installed: readonly ModuleId[], role: Role): NavEntry[] {
  const installedSet = new Set(installed);
  const out: NavEntry[] = [];
  for (const [moduleId, items] of Object.entries(MODULE_NAV) as Array<[ModuleId, NavEntry[]]>) {
    if (!installedSet.has(moduleId)) continue;
    for (const item of items) {
      if (item.permission && !can(role, item.permission)) continue;
      out.push(item);
    }
  }
  return out;
}
