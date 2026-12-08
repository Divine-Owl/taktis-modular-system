import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { CrmService } from '@/modules/crm/service';

export const dynamic = 'force-dynamic';

export default function CrmPage() {
  if (!moduleRegistry.isEnabled('crm')) notFound();

  const customers = CrmService.listCustomers();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <h1 className="text-lg font-bold text-[#0C2C49]">06 CRM &amp; Database</h1>
        <p className="text-xs text-slate-500 mb-4">Customer pipeline &amp; lifetime value synced from orders</p>

        {customers.length === 0 ? (
          <div className="crystal-subcard rounded-xl p-6 text-center text-xs text-slate-500">
            No customer records yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {customers.map((c) => (
              <div key={c.id} className="crystal-subcard rounded-xl p-4 flex items-center justify-between">
                <div>
                  <div className="font-medium text-sm text-[#0C2C49]">{c.name}</div>
                  <div className="text-xs font-mono text-slate-500">{c.phoneOrHandle}</div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-xs font-semibold text-[#7C3AED]">
                    Rp {c.lifetimeValue.toLocaleString('id-ID')} ({c.totalOrders} orders)
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">{c.stage}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </CrystalShell>
  );
}
