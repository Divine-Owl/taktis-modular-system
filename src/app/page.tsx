import Link from 'next/link';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { WarehouseService } from '@/modules/warehouse/service';
import { ProductionService } from '@/modules/production/service';
import { ContentService } from '@/modules/content/service';
import { CrmService } from '@/modules/crm/service';
import { ChatbotService } from '@/modules/chatbot/service';
import { db } from '@/core/db';
import { salesOrders } from '@/modules/sales/schema';

export const dynamic = 'force-dynamic';

function formatIDR(amount: number): string {
  return 'Rp ' + Math.round(amount).toLocaleString('id-ID');
}

export default function DashboardOverviewPage() {
  const navItems = moduleRegistry.getNavItems();
  const enabledModules = moduleRegistry.getEnabledModules();

  const hasWarehouse = moduleRegistry.isEnabled('warehouse');
  const hasProduction = moduleRegistry.isEnabled('production');
  const hasSales = moduleRegistry.isEnabled('sales');
  const hasContent = moduleRegistry.isEnabled('content');
  const hasCrm = moduleRegistry.isEnabled('crm');
  const hasChatbot = moduleRegistry.isEnabled('chatbot');

  const products = hasWarehouse ? WarehouseService.listProducts() : [];
  const lowStockCount = products.filter((p) => p.stock <= p.minStock).length;
  const batches = hasProduction ? ProductionService.listBatches() : [];
  const orders = hasSales ? db.select().from(salesOrders).all() : [];
  const netProfit = orders.reduce((s, o) => s + o.netProfit, 0);
  const posts = hasContent ? ContentService.listPosts() : [];
  const customers = hasCrm ? CrmService.listCustomers() : [];
  const faqs = hasChatbot ? ChatbotService.listFaqs() : [];

  return (
    <CrystalShell navItems={navItems} enabledCount={enabledModules.length}>
      <section className="crystal-panel rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#0C2C49]">
              Operational Control Panel
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Dynamically rendering {enabledModules.length} active TAKTIS modules from{' '}
              <code className="font-mono text-xs bg-white/80 px-1.5 py-0.5 rounded border border-slate-200">
                TAKTIS_MODULES
              </code>
              .
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {enabledModules.map((mod) => (
              <span
                key={mod.id}
                className="text-xs font-mono px-2.5 py-1 rounded-full bg-white/80 border border-slate-200 text-[#0C2C49]"
              >
                {mod.name}
              </span>
            ))}
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {hasWarehouse && (
          <Link href="/warehouse" className="crystal-card rounded-2xl p-5 hover:border-[#0284C7]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#0284C7]">01 Warehouse &amp; Stock</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#38BDF8]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{products.length} SKUs</div>
            <p className="mt-1 text-xs text-slate-500">
              {lowStockCount} low-stock alerts &bull; Auto-synced with orders
            </p>
          </Link>
        )}

        {hasProduction && (
          <Link href="/production" className="crystal-card rounded-2xl p-5 hover:border-[#4F46E5]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#4F46E5]">02 Production Tracking</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#818CF8]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{batches.length} Batches</div>
            <p className="mt-1 text-xs text-slate-500">
              {batches.filter((b) => b.stage !== 'completed').length} active in queue / QC
            </p>
          </Link>
        )}

        {hasSales && (
          <Link href="/sales" className="crystal-card rounded-2xl p-5 hover:border-[#D97706]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#D97706]">04 Sales &amp; Orders</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#FBBF24]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{formatIDR(netProfit)}</div>
            <p className="mt-1 text-xs text-slate-500">
              {orders.length} orders &bull; Net profit after HPP &amp; fees
            </p>
          </Link>
        )}

        {hasContent && (
          <Link href="/content" className="crystal-card rounded-2xl p-5 hover:border-[#059669]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#059669]">05 Content Automation</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#34D399]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{posts.length} Posts</div>
            <p className="mt-1 text-xs text-slate-500">
              {posts.filter((p) => p.status === 'scheduled').length} scheduled for dispatch
            </p>
          </Link>
        )}

        {hasCrm && (
          <Link href="/crm" className="crystal-card rounded-2xl p-5 hover:border-[#7C3AED]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#7C3AED]">06 CRM &amp; Database</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#A78BFA]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{customers.length} Contacts</div>
            <p className="mt-1 text-xs text-slate-500">
              {customers.filter((c) => c.stage === 'repeat').length} repeat buyers tracked
            </p>
          </Link>
        )}

        {hasChatbot && (
          <Link href="/chatbot" className="crystal-card rounded-2xl p-5 hover:border-[#E11D48]/50 transition">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#E11D48]">07 AI Chatbot &amp; Service</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[#FB7185]" />
            </div>
            <div className="mt-3 text-2xl font-bold font-mono text-[#0C2C49]">{faqs.length} FAQs</div>
            <p className="mt-1 text-xs text-slate-500">
              Auto-reply patterns &amp; human handoff rules
            </p>
          </Link>
        )}
      </section>
    </CrystalShell>
  );
}
