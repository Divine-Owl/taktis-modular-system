import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { chatbotAccess } from '@/modules/chatbot/access';
import { inboxCounts } from '@/modules/chatbot/handoff';
import { CONVERSATION_STATUSES, type ConversationStatus } from '@/modules/chatbot/schema';
import { listConversations } from '@/modules/chatbot/threads';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function statusOf(value: string | undefined): ConversationStatus | undefined {
  return value && (CONVERSATION_STATUSES as readonly string[]).includes(value)
    ? (value as ConversationStatus)
    : undefined;
}

export default async function ChatbotPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  requireModulePage('chatbot');
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = chatbotAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Chatbot</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const status = statusOf(query.status);
  const conversations = listConversations(db, { status });
  const counts = inboxCounts(db);

  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Chatbot</h1>
        <p className="mt-1 text-sm text-slate-600">
          {counts.open} terbuka · {counts.needsHuman} butuh manusia · {counts.resolvedToday} selesai hari ini ·{' '}
          {counts.handoffRate}% handoff
        </p>
      </header>

      <nav className="flex flex-wrap gap-2 text-sm">
        <Link
          href="/chatbot"
          className={`rounded border px-3 py-1 ${status ? 'border-slate-300 text-slate-700' : 'border-slate-900 bg-slate-900 text-white'}`}
        >
          Semua
        </Link>
        {CONVERSATION_STATUSES.map((value) => (
          <Link
            key={value}
            href={`/chatbot?status=${value}`}
            className={`rounded border px-3 py-1 ${status === value ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 text-slate-700'}`}
          >
            {value}
          </Link>
        ))}
      </nav>

      <section className="rounded border border-slate-200 bg-white">
        {conversations.length === 0 ? (
          <p className="px-3 py-4 text-sm text-slate-500">Belum ada percakapan.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {conversations.map((conversation) => (
              <li key={conversation.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-3 text-sm">
                <div className="min-w-0">
                  <Link href={`/chatbot/${conversation.id}`} className="font-medium text-slate-900 underline">
                    {conversation.party_name ?? conversation.customer_handle}
                  </Link>
                  <p className="mt-1 text-xs text-slate-500">
                    {conversation.customer_handle} · {conversation.channel} · {conversation.status} ·{' '}
                    {conversation.message_count} pesan
                  </p>
                  <p className="mt-1 truncate text-slate-600">{conversation.last_message_preview ?? 'Belum ada pesan'}</p>
                </div>
                <p className="text-xs text-slate-400">{conversation.last_message_at ?? conversation.created_at}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
