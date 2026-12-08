import { ModuleId, NavItem, TaktisModule } from './types';
import { warehouseModule } from '@/modules/warehouse';
import { salesModule } from '@/modules/sales';

const ALL_MODULES: Record<string, TaktisModule> = {
  warehouse: warehouseModule,
  sales: salesModule,
};

class ModuleRegistry {
  private activeModules = new Map<ModuleId, TaktisModule>();
  private initialized = false;

  boot(): void {
    if (this.initialized) return;
    const raw = process.env.TAKTIS_MODULES ?? 'warehouse';
    const requested = raw.split(',').map((s) => s.trim()).filter(Boolean);

    for (const id of requested) {
      const mod = ALL_MODULES[id];
      if (!mod) {
        console.warn(`[TAKTIS Core] Unknown module "${id}" in TAKTIS_MODULES`);
        continue;
      }
      mod.register();
      this.activeModules.set(mod.id, mod);
    }
    this.initialized = true;
  }

  isEnabled(id: ModuleId): boolean {
    this.boot();
    return this.activeModules.has(id);
  }

  getNavItems(): NavItem[] {
    this.boot();
    return Array.from(this.activeModules.values()).flatMap((m) => m.navItems);
  }
}

export const moduleRegistry = new ModuleRegistry();
