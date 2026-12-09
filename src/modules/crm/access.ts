import { requirePermission, type Role } from '../../core/auth/permissions';

export type CrmAccess = { ok: true; role: Role } | { ok: false; status: 403; code: 'forbidden'; message: string };

/** CM pages need crm.write: owner and staff. */
export function crmAccess(role: Role | null): CrmAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'crm.write');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
