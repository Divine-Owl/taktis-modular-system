import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { WarehouseService } from '@/modules/warehouse/service';

export const dynamic = 'force-dynamic';

export default function WarehousePage() {
  if (!moduleRegistry.isEnabled('warehouse')) notFound();

  const products = WarehouseService.listProducts();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-lg font-bold text-[#0C2C49]">01 Warehouse &amp; Stock</h1>
            <p className="text-xs text-slate-500">SKUs, HPP, and real-time stock ledger</p>
          </div>
          <span className="text-xs font-mono px-2.5 py-1 rounded-full bg-sky-50 text-[#0284C7] border border-sky-200">
            {products.length} SKUs
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2 pr-3">SKU</th>
                <th className="py-2 px-3">Product</th>
                <th className="py-2 px-3 text-right">HPP</th>
                <th className="py-2 px-3 text-right">Sell Price</th>
                <th className="py-2 pl-3 text-right">Stock</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-xs text-slate-400">
                    No SKUs recorded yet. Add products via WarehouseService.
                  </td>
                </tr>
              ) : (
                products.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs">{p.sku}</td>
                    <td className="py-2.5 px-3 font-medium">{p.name}</td>
                    <td className="py-2.5 px-3 text-right font-mono">Rp {p.hpp.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-3 text-right font-mono">Rp {p.sellPrice.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 pl-3 text-right font-mono font-semibold">{p.stock}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </CrystalShell>
  );
}
