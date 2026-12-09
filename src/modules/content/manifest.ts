import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';
import { addDays, jakartaDate } from './calendar';
import { REMINDER_SCHEDULE } from './jobs';

const staticSummary = 'Kampanye, persetujuan, dan kalender konten.';

function jakartaWeekStart(today: string): string {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, -((weekday + 6) % 7));
}

/** Scheduled inside the current Jakarta week, plus every draft. */
export function contentCardSummary(sqlite: Database.Database, now = new Date()): string {
  const monday = jakartaWeekStart(jakartaDate(now.toISOString()));
  const start = new Date(`${monday}T00:00:00+07:00`).toISOString();
  const end = new Date(`${addDays(monday, 7)}T00:00:00+07:00`).toISOString();
  const scheduled = (
    sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM cnt_posts WHERE status = 'scheduled' AND scheduled_at >= ? AND scheduled_at < ?",
      )
      .get(start, end) as { n: number }
  ).n;
  const drafts = (sqlite.prepare("SELECT COUNT(*) AS n FROM cnt_posts WHERE status = 'draft'").get() as { n: number }).n;
  return `${scheduled} terjadwal minggu ini · ${drafts} draft`;
}

export const manifest: ModuleManifest = {
  id: 'content',
  name: 'Konten & Jadwal',
  version: '0.1.0',
  schemaVersion: 2,
  builtForCore: '^0.1',
  requires: [{ id: 'core', range: '^0.1' }],
  enhances: ['sales'],
  permissions: [{ key: 'content.write', label: 'Kelola kampanye, post, dan aset' }],
  navItems: MODULE_NAV.content.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Konten',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return contentCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [{ kind: 'post.reminder', description: 'Pengingat post terjadwal satu jam sebelum waktunya', schedule: REMINDER_SCHEDULE }],
  eventsProduced: ['content.post.scheduled'],
  eventsConsumed: [],
  portsProvided: [],
  portsConsumed: ['FilePort', 'NotificationPort', 'AuditPort'],
  migrations: [{ file: '0001_init.sql' }, { file: '0002_publish.sql' }],
};
