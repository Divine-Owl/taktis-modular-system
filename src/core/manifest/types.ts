import type { EventName } from '../events/catalog';

export const MODULE_IDS = ['warehouse', 'production', 'sales', 'content', 'crm', 'chatbot'] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

export interface NavItem {
  key: string;
  label: string;
  href: string;
  permission?: string;
}

export interface JobDefinition {
  kind: string;
  description: string;
  /** Cron expression when the job is recurring. Null for event-driven jobs. */
  schedule: string | null;
}

export interface ModuleManifest {
  id: ModuleId;
  name: string;
  version: string;
  schemaVersion: number;
  builtForCore: string;
  requires: Array<{ id: string; range: string }>;
  enhances: string[];
  permissions: Array<{ key: string; label: string }>;
  navItems: NavItem[];
  dashboard: {
    label: string;
    summary: string;
    /** Module-supplied live summary. Core passes the handle; the module does the math. */
    summaryFor?: (sqlite: import('better-sqlite3').Database) => string;
  } | null;
  jobs: JobDefinition[];
  eventsProduced: EventName[];
  eventsConsumed: EventName[];
  portsProvided: string[];
  portsConsumed: string[];
  migrations: Array<{ file: string; addon?: string }>;
}

export function isModuleId(value: string): value is ModuleId {
  return (MODULE_IDS as readonly string[]).includes(value);
}
