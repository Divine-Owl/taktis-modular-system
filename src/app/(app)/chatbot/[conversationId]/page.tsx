import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { createMessagingPort } from '@/core/messaging/messaging';
import { chatbotAccess } from '@/modules/chatbot/access';
import { conversationMessages, conversationView, setConversationStatus } from '@/modules/chatbot/threads';
import { isWindowOpen, sendReply } from '@/modules/chatbot/window';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function act(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  const conversationId = String(formData.get('conversationId') ?? '');
  if (!session) redirect(`/chatbot/${conversationId}?error=login%20required`);

  const intent = String(formData.get('intent') ?? '');
  const now = new Date();
  let result: { ok: boolean; message?: string } = { ok: false, message: 'unknown action' };

  if (intent === 'reply') {
    result = sendReply(
      db,
      {
        conversationId,
        body: String(formData.get('body') ?? ''),
        actorUserId: session.id,
        idempotencyKey: `reply:${conversationId}:${now.getTime()}`,
      },
      createMessagingPort(db),
      now,
    );
  } else if (intent === 'template') {
    result = sendReply(
      db,
      {
        conversationId,
        template: String(formData.get('template') ?? ''),
        actorUserId: session.id,
        idempotencyKey: `template:${conversationId}:${now.getTime()}`,
      },
      createMessagingPort(db),
      now,
    );
  } else if (intent === 'status') {
    result = setConversationStatus(
      db,
      {
        conversationId,
        status: String(formData.get('status') ?? ''),
        actorUserId: session.id,
      },
      now,
    );
  }

  revalidatePath(`/chatbot/${conversationId}`);
  revalidatePath('/chatbot');
  if (!result.ok) redirect(`/chatbot/${conversationId}?error=${encodeURIComponent(result.message ?? 'aksi gagal')}`);
  redirect(`/chatbot/${conversationId}`);
}

export default async function ChatbotThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('chatbot');
  const { conversationId } = await params;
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

  const conversation = conversationView(db, conversationId);
  if (!conversation) notFound();
  const messages = conversationMessages(db, conversationId);
  const windowOpen = isWindowOpen(conversation);

  return (
    <section className="max-w-3xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">
            <Link href="/chatbot" className="underline">
              Chatbot
            </Link>{' '}
            / {conversation.party_name ?? conversation.customer_handle}
          </p>
          <h1 className="mt-1 text-xl font-semibold text-slate-900">
            {conversation.party_name ?? conversation.customer_handle}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {conversation.customer_handle} · {conversation.channel} · {conversation.status}
            {windowOpen ? ' · jendela 24 jam terbuka' : ' · jendela 24 jam tertutup'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {conversation.status !== 'needs_human' ? (
            <form action={act}>
              <input type="hidden" name="conversationId" value={conversationId} />
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="status" value="needs_human" />
              <button type="submit" className="rounded border border-amber-400 px-3 py-2 text-sm text-amber-700">
                Butuh manusia
              </button>
            </form>
          ) : null}
          {conversation.status !== 'resolved' ? (
            <form action={act}>
              <input type="hidden" name="conversationId" value={conversationId} />
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="status" value="resolved" />
              <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
                Selesaikan
              </button>
            </form>
          ) : (
            <form action={act}>
              <input type="hidden" name="conversationId" value={conversationId} />
              <input type="hidden" name="intent" value="status" />
              <input type="hidden" name="status" value="bot" />
              <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
                Buka lagi
              </button>
            </form>
          )}
        </div>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}

      <section className="space-y-2 rounded border border-slate-200 bg-white p-3">
        {messages.length === 0 ? <p className="text-sm text-slate-500">Belum ada pesan.</p> : null}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`max-w-[85%] rounded px-3 py-2 text-sm ${
              message.direction === 'inbound' ? 'bg-slate-100 text-slate-800' : 'ml-auto bg-emerald-50 text-emerald-900'
            }`}
          >
            <p className="text-xs text-slate-500">
              {message.sender_type} · {message.created_at}
              {message.direction === 'outbound' ? (
                <span className="ml-2 inline-block rounded bg-white/70 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                  {message.delivery_status}
                </span>
              ) : null}
            </p>
            {message.delivery_status === 'failed' && message.delivery_error ? (
              <p className="mt-0.5 text-xs text-red-700">{message.delivery_error}</p>
            ) : null}
            <p className="mt-1 whitespace-pre-wrap">{message.body}</p>
          </div>
        ))}
      </section>

      <section className="space-y-3 rounded border border-slate-200 bg-white p-3">
        <form action={act} className="space-y-2">
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="intent" value="reply" />
          <textarea
            name="body"
            rows={3}
            disabled={!windowOpen}
            placeholder={windowOpen ? 'Balasan bebas' : 'Jendela 24 jam tertutup; gunakan template'}
            className="w-full rounded border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
          />
          <button
            type="submit"
            disabled={!windowOpen}
            className="rounded bg-slate-900 px-3 py-2 text-sm text-white disabled:bg-slate-300"
          >
            Kirim balasan
          </button>
        </form>
        <form action={act} className="flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="intent" value="template" />
          <label className="text-sm text-slate-600">
            Template
            <input
              name="template"
              className="ml-2 rounded border border-slate-300 px-2 py-1 text-sm"
              placeholder="order_update"
            />
          </label>
          <button type="submit" className="rounded border border-slate-300 px-3 py-2 text-sm text-slate-700">
            Kirim template
          </button>
        </form>
      </section>
    </section>
  );
}
