import { ModuleId, NavItem, TaktisModule } from './types';
import { registerCoreWebhooks } from '@/core/webhooks/dispatcher';
import { warehouseModule } from '@/modules/warehouse';
import { productionModule } from '@/modules/production';
import { salesModule } from '@/modules/sales';
import { contentModule } from '@/modules/content';
import { crmModule } from '@/modules/crm';
import { chatbotModule } from '@/modules/chatbot';

const ALL_MODULES: Record<ModuleId, TaktisModule> = {
  warehouse: warehouseModule,
  production: productionModule,
  sales: salesModule,
  content: contentModule,
  crm: crmModule,
  chatbot: chatbotModule,
};

class ModuleRegistry {
  private activeModules = new Map<ModuleId, TaktisModule>();
  private initialized = false;

  boot(): void {
    if (this.initialized) return;

    // 03 Web, API & TAKTIS Core is always active
    registerCoreWebhooks();

    const raw = process.env.TAKTIS_MODULES ?? 'warehouse,sales';
    const requested = raw.split(',').map((s) => s.trim()).filter(Boolean);

    for (const id of requested) {
      const mod = ALL_MODULES[id as ModuleId];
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

  getEnabledModules(): Array<{ id: ModuleId; name: string; version: string }> {
    this.boot();
    return Array.from(this.activeModules.values()).map((m) => ({
      id: m.id,
      name: m.name,
      version: m.version,
    }));
  }

  getNavItems(): NavItem[] {
    this.boot();
    return Array.from(this.activeModules.values()).flatMap((m) => m.navItems);
  }
}

export const moduleRegistry = new ModuleRegistry();
