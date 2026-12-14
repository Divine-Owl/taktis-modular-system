import Link from 'next/link';
import { cookies } from 'next/headers';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { contentAccess } from '@/modules/content/access';
import { calendarMonth, calendarWeek, jakartaDate } from '@/modules/content/calendar';
import { STATUS_LABEL } from '@/modules/content/labels';
import { requireModulePage } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + delta;
  const date = new Date(Date.UTC(year, index, 1));
  return date.toISOString().slice(0, 7);
}

const WEEKDAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

export default async function ContentCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; date?: string; view?: string }>;
}) {
  requireModulePage('content');
  const query = await searchParams;
  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const access = contentAccess(token ? findSession(db, token)?.role ?? null : null);
  if (!access.ok) {
    return (
      <section className="space-y-6">
        <h1 className="text-xl font-semibold text-slate-900">Kalender konten</h1>
        <p className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">Akses ditolak: {access.message}</p>
      </section>
    );
  }

  const today = jakartaDate(new Date().toISOString());
  const month = /^\d{4}-\d{2}$/.test(query.month ?? '') ? (query.month as string) : today.slice(0, 7);
  const view = query.view === 'week' ? 'week' : 'month';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date ?? '') ? (query.date as string) : today;
  const days = view === 'week' ? calendarWeek(db, date) : calendarMonth(db, month);
  const firstWeekday = view === 'month' ? (new Date(`${days[0].date}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">
            <Link href="/content" className="underline">
              Konten
            </Link>{' '}
            / Kalender
          </p>
          <h1 className="text-xl font-semibold text-slate-900">{view === 'week' ? `Minggu ${days[0].date}` : month}</h1>
          <p className="mt-1 text-sm text-slate-600">Zona waktu Asia/Jakarta. Hanya post disetujui dan terjadwal.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          {view === 'month' ? (
            <>
              <Link
                href={`/content/calendar?month=${shiftMonth(month, -1)}`}
                className="rounded border border-slate-300 px-3 py-2 text-slate-700"
              >
                Bulan lalu
              </Link>
              <Link
                href={`/content/calendar?month=${shiftMonth(month, 1)}`}
                className="rounded border border-slate-300 px-3 py-2 text-slate-700"
              >
                Bulan depan
              </Link>
              <Link href={`/content/calendar?view=week&date=${today}`} className="rounded border border-slate-300 px-3 py-2 text-slate-700">
                Minggu ini
              </Link>
            </>
          ) : (
            <>
              <Link href={`/content/calendar?view=week&date=${days[0].date}`} className="rounded border border-slate-300 px-3 py-2 text-slate-700">
                Minggu lalu
              </Link>
              <Link
                href={`/content/calendar?view=week&date=${new Date(Date.parse(`${days[6].date}T00:00:00Z`) + 86_400_000)
                  .toISOString()
                  .slice(0, 10)}`}
                className="rounded border border-slate-300 px-3 py-2 text-slate-700"
              >
                Minggu depan
              </Link>
              <Link href={`/content/calendar?month=${month}`} className="rounded border border-slate-300 px-3 py-2 text-slate-700">
                Tampilan bulan
              </Link>
            </>
          )}
        </div>
      </header>

      <div className="grid grid-cols-7 gap-1 text-xs uppercase text-slate-500">
        {WEEKDAYS.map((day) => (
          <span key={day} className="px-2 py-1">
            {day}
          </span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: firstWeekday }).map((_, index) => (
          <div key={`blank-${index}`} className="min-h-24 rounded border border-transparent" />
        ))}
        {days.map((day) => {
          const isToday = day.date === today;
          return (
            <div
              key={day.date}
              className={`min-h-24 rounded border p-2 ${isToday ? 'border-slate-900 bg-white' : 'border-slate-200 bg-white'}`}
            >
              <p className={`text-xs ${isToday ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{day.date.slice(8)}</p>
              <ul className="mt-1 space-y-1">
                {day.posts.map((post) => (
                  <li key={post.id}>
                    <Link href={`/content/posts/${post.id}`} className="block rounded bg-slate-100 px-1 py-0.5 text-xs text-slate-800">
                      {post.title || post.caption.slice(0, 24)}
                      <span className="block text-[10px] text-slate-500">
                        {post.platform} · {STATUS_LABEL[post.status]}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
