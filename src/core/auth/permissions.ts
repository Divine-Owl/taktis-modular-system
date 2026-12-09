export type Role = 'owner' | 'staff';

export const PERMISSIONS = {
  'users.manage': ['owner'],
  'license.manage': ['owner'],
  'backup.run': ['owner'],
  'settings.write': ['owner'],
  'catalog.write': ['owner', 'staff'],
  'parties.write': ['owner', 'staff'],
  'files.read': ['owner', 'staff'],
  'files.write': ['owner', 'staff'],
  'sales.write': ['owner', 'staff'],
  'sales.price_override': ['owner'],
  'warehouse.write': ['owner', 'staff'],
  'production.write': ['owner', 'staff'],
  'content.write': ['owner', 'staff'],
  'crm.write': ['owner', 'staff'],
  'chatbot.reply': ['owner', 'staff'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export interface GuardFailure {
  ok: false;
  status: 403;
  code: 'forbidden';
  message: string;
}

export type GuardResult = { ok: true } | GuardFailure;

export function requirePermission(role: Role, permission: Permission): GuardResult {
  if (can(role, permission)) return { ok: true };
  return { ok: false, status: 403, code: 'forbidden', message: `role ${role} lacks ${permission}` };
}
