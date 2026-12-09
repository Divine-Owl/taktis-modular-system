import type Database from 'better-sqlite3';
import type { PostRow, PostStatus } from './schema';

/** Jakarta is a fixed UTC+7 with no daylight saving. */
export const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface CalendarDay {
  date: string;
  posts: PostRow[];
}

const CALENDAR_STATUSES: PostStatus[] = ['approved', 'scheduled'];

export function jakartaDate(iso: string): string {
  return new Date(new Date(iso).getTime() + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const base = Date.parse(`${date}T00:00:00Z`);
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

function monthDays(month: string): string[] {
  const first = `${month}-01`;
  const nextMonth = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1),
  ).toISOString().slice(0, 7);
  const days: string[] = [];
  let cursor = first;
  while (cursor.slice(0, 7) === month && cursor < `${nextMonth}-01`) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

function postsBetween(
  sqlite: Database.Database,
  startUtcIso: string,
  endUtcIso: string,
  statuses: PostStatus[] = CALENDAR_STATUSES,
): PostRow[] {
  const placeholders = statuses.map(() => '?').join(', ');
  return sqlite
    .prepare(
      `SELECT * FROM cnt_posts
       WHERE scheduled_at IS NOT NULL AND scheduled_at >= ? AND scheduled_at < ?
         AND status IN (${placeholders})
       ORDER BY scheduled_at, id`,
    )
    .all(startUtcIso, endUtcIso, ...statuses) as PostRow[];
}

function groupByJakartaDay(posts: PostRow[], days: string[]): CalendarDay[] {
  const buckets = new Map<string, PostRow[]>(days.map((date) => [date, []]));
  for (const post of posts) {
    const day = jakartaDate(post.scheduled_at as string);
    const bucket = buckets.get(day);
    if (bucket) bucket.push(post);
  }
  return days.map((date) => ({ date, posts: buckets.get(date) ?? [] }));
}

/** CT-03: a month in Asia/Jakarta. A UTC time late on the last day may land in the next month. */
export function calendarMonth(
  sqlite: Database.Database,
  month: string,
  statuses: PostStatus[] = CALENDAR_STATUSES,
): CalendarDay[] {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`invalid month: ${month}`);
  const days = monthDays(month);
  const start = new Date(`${days[0]}T00:00:00+07:00`).toISOString();
  const end = new Date(`${addDays(days[days.length - 1], 1)}T00:00:00+07:00`).toISOString();
  return groupByJakartaDay(postsBetween(sqlite, start, end, statuses), days);
}

/** CT-03: the Monday-based week containing a Jakarta date. */
export function calendarWeek(
  sqlite: Database.Database,
  date: string,
  statuses: PostStatus[] = CALENDAR_STATUSES,
): CalendarDay[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid date: ${date}`);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  const days = Array.from({ length: 7 }, (_, offset) => addDays(monday, offset));
  const start = new Date(`${days[0]}T00:00:00+07:00`).toISOString();
  const end = new Date(`${addDays(days[6], 1)}T00:00:00+07:00`).toISOString();
  return groupByJakartaDay(postsBetween(sqlite, start, end, statuses), days);
}

export function postsForDay(sqlite: Database.Database, date: string): PostRow[] {
  const start = new Date(`${date}T00:00:00+07:00`).toISOString();
  const end = new Date(`${addDays(date, 1)}T00:00:00+07:00`).toISOString();
  return postsBetween(sqlite, start, end);
}
