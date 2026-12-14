import type Database from 'better-sqlite3';
import { can, type Permission, type Role } from '@/core/auth/permissions';
import { dashboardCards, type DashboardCard } from '@/core/dashboard/cards';
import { currentLicense } from '@/core/license/license';
import { MODULE_MANIFESTS } from '@/core/manifest/registry.generated';
import type { ModuleId as ManifestModuleId, ModuleManifest } from '@/core/manifest/types';
import type { NavEntry } from '@/core/settings/nav';
import { registerCoreWebhooks } from '@/core/webhooks/dispatcher';
import { chatbotModule } from '@/modules/chatbot';
import { contentModule } from '@/modules/content';
import { crmModule } from '@/modules/crm';
import { productionModule } from '@/modules/production';
import { salesModule } from '@/modules/sales';
import { warehouseModule } from '@/modules/warehouse';
import { ModuleId, NavItem, TaktisModule } from './types';

const ALL_MODULES: Record<ModuleId, TaktisModule> = {
  warehouse: warehouseModule,
  production: productionModule,
  sales: salesModule,
  content: contentModule,
  crm: crmModule,
  chatbot: chatbotModule,
};

const MANIFEST_BY_ID = new Map<ManifestModuleId, ModuleManifest>(
  MODULE_MANIFESTS.map((manifest) => [manifest.id, manifest]),
);

/**
 * Single source of truth for enabled modules:
 * 1. Backed by generated manifests (`MODULE_MANIFESTS`)
 * 2. Filtered by `TAKTIS_MODULES` env var when set
 * 3. Restricted by license claims when a license file/state is present
 */
export function getEnabledModules(): ManifestModuleId[] {
  const rawEnv = process.env.TAKTIS_MODULES;
  const requested: ManifestModuleId[] =
    rawEnv !== undefined
      ? rawEnv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .filter((id): id is ManifestModuleId => {
            if (!MANIFEST_BY_ID.has(id as ManifestModuleId)) {
              console.warn(`[TAKTIS Core] Unknown module "${id}" in TAKTIS_MODULES`);
              return false;
            }
            return true;
          })
      : MODULE_MANIFESTS.map((m) => m.id);

  const uniqueRequested = Array.from(new Set(requested));
  const license = currentLicense();

  if (license.reason === 'missing') {
    return uniqueRequested;
  }
  if (!license.valid || !license.claims) {
    return [];
  }
  const licensedSet = new Set(license.claims.modules);
  return uniqueRequested.filter((id) => licensedSet.has(id));
}

export function isModuleEnabled(id: string): boolean {
  return getEnabledModules().includes(id as ManifestModuleId);
}

export function getEnabledNavItems(role: Role = 'owner'): NavEntry[] {
  const enabledSet = new Set(getEnabledModules());
  const out: NavEntry[] = [];
  for (const manifest of MODULE_MANIFESTS) {
    if (!enabledSet.has(manifest.id)) continue;
    for (const item of manifest.navItems) {
      if (item.permission && !can(role, item.permission as Permission)) continue;
      out.push({
        moduleId: manifest.id,
        key: item.key,
        label: item.label,
        href: item.href,
        permission: item.permission as Permission | undefined,
      });
    }
  }
  return out;
}

export function getEnabledWidgets(sqlite?: Database.Database): DashboardCard[] {
  return dashboardCards(MODULE_MANIFESTS, getEnabledModules(), sqlite);
}

class ModuleRegistry {
  private activeModules = new Map<ModuleId, TaktisModule>();
  private initialized = false;

  boot(): void {
    if (this.initialized) return;

    // 03 Web, API & TAKTIS Core is always active
    registerCoreWebhooks();

    for (const id of getEnabledModules()) {
      const mod = ALL_MODULES[id];
      if (!mod) continue;
      mod.register();
      this.activeModules.set(mod.id, mod);
    }
    this.initialized = true;
  }

  isEnabled(id: ModuleId): boolean {
    return isModuleEnabled(id);
  }

  getEnabledModules(): Array<{ id: ModuleId; name: string; version: string }> {
    return getEnabledModules().map((id) => {
      const manifest = MANIFEST_BY_ID.get(id)!;
      return {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
      };
    });
  }

  getNavItems(): NavItem[] {
    return getEnabledNavItems().map((item) => ({
      label: item.label,
      href: item.href,
      icon: item.key,
      requiredPermission: item.permission,
    }));
  }
}

export const moduleRegistry = new ModuleRegistry();
