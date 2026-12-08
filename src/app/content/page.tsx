import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { ContentService } from '@/modules/content/service';

export const dynamic = 'force-dynamic';

export default function ContentPage() {
  if (!moduleRegistry.isEnabled('content')) notFound();

  const posts = ContentService.listPosts();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <h1 className="text-lg font-bold text-[#0C2C49]">05 Content Automation</h1>
        <p className="text-xs text-slate-500 mb-4">Scheduled posts &amp; n8n campaign triggers</p>

        {posts.length === 0 ? (
          <div className="crystal-subcard rounded-xl p-6 text-center text-xs text-slate-500">
            No content posts scheduled yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {posts.map((p) => (
              <div key={p.id} className="crystal-subcard rounded-xl p-4 flex items-center justify-between">
                <div>
                  <div className="text-xs font-mono text-[#059669] uppercase">{p.platform}</div>
                  <div className="font-medium text-sm text-[#0C2C49]">{p.title}</div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-mono bg-emerald-50 text-[#059669]">
                  {p.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </CrystalShell>
  );
}
