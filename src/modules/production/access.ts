import { requirePermission, type Role } from '../../core/auth/permissions';

export type ProductionAccess =
  | { ok: true; role: Role }
  | { ok: false; status: 403; code: 'forbidden'; message: string };

/** PR pages and API need production.write: owner and staff. */
export function productionAccess(role: Role | null): ProductionAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'production.write');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
