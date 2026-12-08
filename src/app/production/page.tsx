import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { ProductionService } from '@/modules/production/service';

export const dynamic = 'force-dynamic';

export default function ProductionPage() {
  if (!moduleRegistry.isEnabled('production')) notFound();

  const batches = ProductionService.listBatches();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <h1 className="text-lg font-bold text-[#0C2C49]">02 Production Tracking</h1>
        <p className="text-xs text-slate-500 mb-4">Work orders, stage transitions, and finished-goods output</p>

        {batches.length === 0 ? (
          <div className="crystal-subcard rounded-xl p-6 text-center text-xs text-slate-500">
            No production batches queued yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {batches.map((b) => (
              <div key={b.id} className="crystal-subcard rounded-xl p-4 flex items-center justify-between">
                <div>
                  <div className="font-mono text-xs text-[#4F46E5] font-semibold">{b.batchCode}</div>
                  <div className="font-medium text-sm text-[#0C2C49] mt-0.5">
                    {b.outputSku} &times; {b.targetQty}
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-mono bg-indigo-50 text-[#4F46E5]">
                  {b.stage}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </CrystalShell>
  );
}
