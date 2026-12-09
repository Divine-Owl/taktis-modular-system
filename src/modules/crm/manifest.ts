import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';
import { TASK_DUE_SCHEDULE } from './tasks';

const staticSummary = 'Pipeline, interaksi, tugas, dan impor kontak.';

/** CM-08 style math on the dashboard: leads, open due tasks, repeat share. */
export function crmCardSummary(sqlite: Database.Database, now = new Date()): string {
  const leads = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM crm_profiles WHERE stage = 'lead'").get() as { n: number }
  ).n;
  const due = (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM crm_tasks WHERE status = 'open' AND due_at <= ?")
      .get(now.toISOString()) as { n: number }
  ).n;
  const repeat = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM crm_profiles WHERE stage = 'repeat'").get() as { n: number }
  ).n;
  const buyers = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM crm_profiles WHERE stage IN ('customer', 'repeat')").get() as { n: number }
  ).n;
  const rate = buyers === 0 ? 0 : Math.round((repeat / buyers) * 100);
  return `${leads} lead · ${due} tugas jatuh tempo · ${rate}% repeat`;
}

export const manifest: ModuleManifest = {
  id: 'crm',
  name: 'CRM & Pelanggan',
  version: '0.1.0',
  schemaVersion: 2,
  builtForCore: '^0.1',
  requires: [{ id: 'core', range: '^0.1' }],
  enhances: ['sales', 'chatbot'],
  permissions: [{ key: 'crm.write', label: 'Kelola pelanggan, pipeline, dan tugas' }],
  navItems: MODULE_NAV.crm.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Pelanggan',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return crmCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [{ kind: 'task.due', description: 'Pengingat tugas CRM yang jatuh tempo', schedule: TASK_DUE_SCHEDULE }],
  eventsProduced: ['crm.stage.changed'],
  eventsConsumed: ['sales.order.paid', 'chatbot.conversation.resolved', 'core.party.merged'],
  portsProvided: ['PartyMergePort'],
  portsConsumed: ['PartyPort', 'OrderPort', 'ConversationPort', 'NotificationPort', 'AuditPort', 'FilePort'],
  migrations: [{ file: '0001_init.sql' }, { file: '0002_broadcast.sql' }],
};
