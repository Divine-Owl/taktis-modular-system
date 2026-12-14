import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { findPartyById } from '@/core/parties/parties';
import { crmAccess } from '@/modules/crm/access';
import { logInteraction, partyInteractions } from '@/modules/crm/interactions';
import { duplicatePhoneCandidates, pendingCandidates, requestMerge } from '@/modules/crm/merge';
import { moveStage, stageHistory } from '@/modules/crm/pipeline';
import { profileByParty, setDoNotContact, updateProfile } from '@/modules/crm/profiles';
import { CHANNELS, STAGES } from '@/modules/crm/schema';
import { createTask, partyTasks, setTaskStatus } from '@/modules/crm/tasks';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

async function act(formData: FormData): Promise<void> {
  'use server';
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  const partyId = String(formData.get('partyId') ?? '');
  if (!session) redirect(`/crm/${partyId}?error=login%20required`);

  const intent = String(formData.get('intent') ?? '');
  let result: { ok: boolean; message?: string } = { ok: false, message: 'unknown action' };
  const now = new Date();

  if (intent === 'edit') {
    const birthday = String(formData.get('birthday') ?? '').trim();
    result = updateProfile(
      db,
      {
        partyId,
        source: String(formData.get('source') ?? ''),
        notes: String(formData.get('notes') ?? ''),
        birthday: birthday === '' ? null : birthday,
        tags: String(formData.get('tags') ?? '')
          .split(',')
          .map((tag) => tag.trim())
          .filter((tag) => tag !== ''),
        actorUserId: session.id,
      },
      now,
    );
  } else if (intent === 'stage') {
    result = moveStage(
      db,
      {
        partyId,
        to: String(formData.get('to') ?? ''),
        reason: String(formData.get('reason') ?? ''),
        actorUserId: session.id,
      },
      now,
    );
  } else if (intent === 'dnc') {
    result = setDoNotContact(
      db,
      { partyId, doNotContact: String(formData.get('doNotContact') ?? '') === '1', actorUserId: session.id },
      now,
    );
  } else if (intent === 'interaction') {
    result = logInteraction(
      db,
      {
        partyId,
        channel: String(formData.get('channel') ?? ''),
        direction: String(formData.get('direction') ?? ''),
        summary: String(formData.get('summary') ?? ''),
        sourceModule: 'crm',
        sourceId: `manual:${Date.now()}`,
        actorUserId: session.id,
      },
      now,
    );
  } else if (intent === 'task') {
    result = createTask(
      db,
      {
        partyId,
        title: String(formData.get('title') ?? ''),
        dueAt: String(formData.get('dueAt') ?? ''),
        assigneeUserId: session.id,
        source: 'manual',
        actorUserId: session.id,
      },
      now,
    );
  } else if (intent === 'task-done' || intent === 'task-cancel') {
    result = setTaskStatus(
      db,
      {
        taskId: String(formData.get('taskId') ?? ''),
        status: intent === 'task-done' ? 'done' : 'cancelled',
        actorUserId: session.id,
      },
      now,
    );
  } else if (intent === 'merge') {
    result = requestMerge(
      db,
      { partyAId: partyId, partyBId: String(formData.get('partyBId') ?? ''), actorUserId: session.id },
      now,
    );
  }

  revalidatePath(`/crm/${partyId}`);
  revalidatePath('/crm');
  if (!result.ok) redirect(`/crm/${partyId}?error=${encodeURIComponent(result.message ?? 'aksi gagal')}`);
  redirect(`/crm/${partyId}`);
}

export default async function CrmDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ partyId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  requireModulePage('crm');
  const { partyId } = await params;
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = crmAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Pelanggan</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const party = findPartyById(db, partyId);
  const profile = profileByParty(db, partyId);
  if (!party || !profile) notFound();

  const interactions = partyInteractions(db, partyId, 30);
  const tasks = partyTasks(db, partyId);
  const duplicates = duplicatePhoneCandidates(db, partyId);
  const candidates = pendingCandidates(db).filter(
    (candidate) => candidate.party_a_id === partyId || candidate.party_b_id === partyId,
  );
  const history = stageHistory(db, partyId);

  return (
    <section className="max-w-4xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">
            <Link href="/crm" className="underline">
              Pelanggan
            </Link>{' '}
            / {profile.name}
          </p>
          <h1 className="mt-1 text-xl font-semibold text-slate-900">{profile.name}</h1>
          <p className="mt-1 text-sm text-slate-600">
            {profile.stage} · {profile.phone ?? 'tanpa telepon'} · {profile.email ?? 'tanpa email'}
          </p>
        </div>
        <form action={act}>
          <input type="hidden" name="partyId" value={partyId} />
          <input type="hidden" name="intent" value="dnc" />
          <input type="hidden" name="doNotContact" value={profile.do_not_contact ? '0' : '1'} />
          <button
            type="submit"
            className={`rounded border px-3 py-2 text-sm ${profile.do_not_contact ? 'border-red-400 text-red-700' : 'border-slate-300 text-slate-700'}`}
          >
            {profile.do_not_contact ? 'Boleh dihubungi lagi' : 'Jangan dihubungi'}
          </button>
        </form>
      </header>

      {query.error ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{query.error}</p>
      ) : null}

      {profile.do_not_contact ? (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          Party ini ditandai jangan dihubungi. Broadcast dan pesan otomatis harus melewatinya.
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-900">Profil</h2>
          <form action={act} className="mt-3 space-y-3 text-sm">
            <input type="hidden" name="partyId" value={partyId} />
            <input type="hidden" name="intent" value="edit" />
            <label className="block">
              <span className="text-slate-700">Sumber</span>
              <input name="source" defaultValue={profile.source} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
            </label>
            <label className="block">
              <span className="text-slate-700">Ulang tahun</span>
              <input
                name="birthday"
                type="date"
                defaultValue={profile.birthday ?? ''}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="block">
              <span className="text-slate-700">Tag (pisahkan dengan koma)</span>
              <input
                name="tags"
                defaultValue={profile.tags.join(', ')}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="block">
              <span className="text-slate-700">Catatan</span>
              <textarea name="notes" rows={3} defaultValue={profile.notes} className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
            </label>
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Simpan profil
            </button>
          </form>
        </section>

        <section className="rounded border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-medium text-slate-900">Pindah tahap</h2>
          <form action={act} className="mt-3 space-y-3 text-sm">
            <input type="hidden" name="partyId" value={partyId} />
            <input type="hidden" name="intent" value="stage" />
            <label className="block">
              <span className="text-slate-700">Tahap tujuan</span>
              <select name="to" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2">
                {STAGES.filter((stage) => stage !== profile.stage).map((stage) => (
                  <option key={stage} value={stage}>
                    {stage}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-slate-700">Alasan</span>
              <input name="reason" required className="mt-1 w-full rounded border border-slate-300 px-3 py-2" />
            </label>
            <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
              Pindahkan
            </button>
          </form>

          <h3 className="mt-6 text-sm font-medium text-slate-900">Riwayat tahap</h3>
          {history.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Belum ada perpindahan.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-xs text-slate-600">
              {history.map((move) => (
                <li key={move.id}>
                  {move.from_stage} ke {move.to_stage} · {move.reason} · {move.created_at}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="rounded border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-medium text-slate-900">Interaksi</h2>
        <form action={act} className="mt-3 flex flex-wrap items-end gap-2 text-sm">
          <input type="hidden" name="partyId" value={partyId} />
          <input type="hidden" name="intent" value="interaction" />
          <label className="block">
            <span className="text-slate-700">Kanal</span>
            <select name="channel" className="mt-1 rounded border border-slate-300 px-2 py-1">
              {CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  {channel}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-slate-700">Arah</span>
            <select name="direction" className="mt-1 rounded border border-slate-300 px-2 py-1">
              <option value="outbound">outbound</option>
              <option value="inbound">inbound</option>
            </select>
          </label>
          <label className="block flex-1">
            <span className="text-slate-700">Ringkasan</span>
            <input name="summary" required className="mt-1 w-full rounded border border-slate-300 px-2 py-1" />
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Catat
          </button>
        </form>

        {interactions.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Belum ada interaksi.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {interactions.map((interaction) => (
              <li key={interaction.id} className="py-2">
                <p className="text-slate-900">{interaction.summary}</p>
                <p className="text-xs text-slate-500">
                  {interaction.channel} · {interaction.direction} · {interaction.occurred_at}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-medium text-slate-900">Tugas</h2>
        <form action={act} className="mt-3 flex flex-wrap items-end gap-2 text-sm">
          <input type="hidden" name="partyId" value={partyId} />
          <input type="hidden" name="intent" value="task" />
          <label className="block flex-1">
            <span className="text-slate-700">Judul</span>
            <input name="title" required className="mt-1 w-full rounded border border-slate-300 px-2 py-1" />
          </label>
          <label className="block">
            <span className="text-slate-700">Jatuh tempo</span>
            <input name="dueAt" type="datetime-local" required className="mt-1 rounded border border-slate-300 px-2 py-1" />
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
            Tambah
          </button>
        </form>

        {tasks.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Belum ada tugas.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {tasks.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="text-slate-900">{task.title}</p>
                  <p className="text-xs text-slate-500">
                    {task.status} · {task.due_at}
                  </p>
                </div>
                {task.status === 'open' ? (
                  <div className="flex gap-2">
                    <form action={act}>
                      <input type="hidden" name="partyId" value={partyId} />
                      <input type="hidden" name="intent" value="task-done" />
                      <input type="hidden" name="taskId" value={task.id} />
                      <button type="submit" className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700">
                        Selesai
                      </button>
                    </form>
                    <form action={act}>
                      <input type="hidden" name="partyId" value={partyId} />
                      <input type="hidden" name="intent" value="task-cancel" />
                      <input type="hidden" name="taskId" value={task.id} />
                      <button type="submit" className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700">
                        Batalkan
                      </button>
                    </form>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-medium text-slate-900">Duplikat</h2>
        <p className="mt-1 text-xs text-slate-500">
          Sinyal duplikat hanya nomor telepon yang sama setelah normalisasi. Core yang menjalankan merge.
        </p>
        {duplicates.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Tidak ada duplikat.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {duplicates.map((duplicate) => (
              <li key={duplicate.otherPartyId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {duplicate.otherName} · {duplicate.normalizedPhone}
                </span>
                <form action={act}>
                  <input type="hidden" name="partyId" value={partyId} />
                  <input type="hidden" name="intent" value="merge" />
                  <input type="hidden" name="partyBId" value={duplicate.otherPartyId} />
                  <button type="submit" className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700">
                    Ajukan merge
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
        {candidates.length > 0 ? (
          <p className="mt-3 text-xs text-slate-600">
            {candidates.length} permintaan merge menunggu Core.
          </p>
        ) : null}
      </section>
    </section>
  );
}
