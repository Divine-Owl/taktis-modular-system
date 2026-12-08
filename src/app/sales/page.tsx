import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { db } from '@/core/db';
import { salesOrders } from '@/modules/sales/schema';

export const dynamic = 'force-dynamic';

export default function SalesPage() {
  if (!moduleRegistry.isEnabled('sales')) notFound();

  const orders = db.select().from(salesOrders).all();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <h1 className="text-lg font-bold text-[#0C2C49]">04 Sales &amp; Orders</h1>
        <p className="text-xs text-slate-500 mb-4">Multi-channel orders with HPP &amp; marketplace fee snapshots</p>

        {orders.length === 0 ? (
          <div className="crystal-subcard rounded-xl p-6 text-center text-xs text-slate-500">
            No orders recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2 pr-3">Order ID</th>
                  <th className="py-2 px-3">Channel</th>
                  <th className="py-2 px-3 text-right">Gross</th>
                  <th className="py-2 px-3 text-right">Fees</th>
                  <th className="py-2 pl-3 text-right">Net Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs">{o.id}</td>
                    <td className="py-2.5 px-3">{o.channel}</td>
                    <td className="py-2.5 px-3 text-right font-mono">Rp {o.grossTotal.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-rose-600">-Rp {o.feeAmount.toLocaleString('id-ID')}</td>
                    <td className="py-2.5 pl-3 text-right font-mono font-semibold text-emerald-700">Rp {o.netProfit.toLocaleString('id-ID')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </CrystalShell>
  );
}
