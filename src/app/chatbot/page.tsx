import { notFound } from 'next/navigation';
import { moduleRegistry } from '@/core/modules/registry';
import { CrystalShell } from '@/components/CrystalShell';
import { ChatbotService } from '@/modules/chatbot/service';

export const dynamic = 'force-dynamic';

export default function ChatbotPage() {
  if (!moduleRegistry.isEnabled('chatbot')) notFound();

  const faqs = ChatbotService.listFaqs();

  return (
    <CrystalShell
      navItems={moduleRegistry.getNavItems()}
      enabledCount={moduleRegistry.getEnabledModules().length}
    >
      <div className="crystal-panel rounded-2xl p-5 sm:p-6">
        <h1 className="text-lg font-bold text-[#0C2C49]">07 AI Chatbot &amp; Service</h1>
        <p className="text-xs text-slate-500 mb-4">FAQ auto-reply patterns &amp; human handoff rules</p>

        {faqs.length === 0 ? (
          <div className="crystal-subcard rounded-xl p-6 text-center text-xs text-slate-500">
            No FAQ patterns configured yet.
          </div>
        ) : (
          <div className="space-y-2.5">
            {faqs.map((f) => (
              <div key={f.id} className="crystal-subcard rounded-xl p-4">
                <div className="font-mono text-xs text-[#E11D48] font-semibold">
                  Match: &quot;{f.questionPattern}&quot;
                </div>
                <div className="text-sm text-[#0C2C49] mt-1">{f.answerText}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </CrystalShell>
  );
}
