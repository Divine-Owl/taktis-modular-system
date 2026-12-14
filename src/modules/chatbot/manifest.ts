import type Database from 'better-sqlite3';
import type { ModuleManifest } from '../../core/manifest/types';
import { MODULE_NAV } from '../../core/settings/nav';

const staticSummary = 'Inbox WhatsApp, jawaban FAQ, dan handoff ke manusia.';

/** Header math on the dashboard: open threads and threads waiting for a human. */
export function chatbotCardSummary(sqlite: Database.Database): string {
  const open = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status <> 'resolved'").get() as { n: number }
  ).n;
  const needsHuman = (
    sqlite.prepare("SELECT COUNT(*) AS n FROM bot_conversations WHERE status = 'needs_human'").get() as { n: number }
  ).n;
  return `${open} terbuka · ${needsHuman} butuh manusia`;
}

export const manifest: ModuleManifest = {
  id: 'chatbot',
  name: '07 AI Chatbot & Service',
  version: '0.1.0',
  schemaVersion: 4,
  builtForCore: '^0.1',
  requires: [{ id: 'core', range: '^0.1' }],
  enhances: ['crm'],
  permissions: [{ key: 'chatbot.reply', label: 'Balas percakapan dan kelola bot' }],
  navItems: MODULE_NAV.chatbot.map((item) => ({
    key: item.key,
    label: item.label,
    href: item.href,
    permission: item.permission,
  })),
  dashboard: {
    label: 'Chatbot',
    summary: staticSummary,
    summaryFor: (sqlite) => {
      try {
        return chatbotCardSummary(sqlite);
      } catch {
        return staticSummary;
      }
    },
  },
  jobs: [],
  eventsProduced: ['chatbot.handoff.requested', 'chatbot.conversation.resolved'],
  eventsConsumed: [],
  portsProvided: ['ConversationPort', 'PartyMergePort'],
  portsConsumed: [
    'PartyPort',
    'MessagingPort',
    'NotificationPort',
    'AuditPort',
    'OrderPort',
    'StockPort',
    'CatalogPort',
    'LocationPort',
  ],
  migrations: [
    { file: '0001_init.sql' },
    { file: '0002_ratelimit.sql' },
    { file: '0003_llm.sql' },
    { file: '0004_message_core_link.sql' },
  ],
};
