import { requirePermission, type Role } from '../../core/auth/permissions';

export type SalesAccess =
  | { ok: true; role: Role }
  | { ok: false; status: 403; code: 'forbidden'; message: string };

/** SL gate: the sales pages and API need sales.write. */
export function salesAccess(role: Role | null): SalesAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'sales.write');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
