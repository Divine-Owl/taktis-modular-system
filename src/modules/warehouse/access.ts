import { requirePermission, type Role } from '../../core/auth/permissions';

export type WarehouseAccess =
  | { ok: true; role: Role }
  | { ok: false; status: 403; code: 'forbidden'; message: string };

/** WH-11 gate: the warehouse pages and API need warehouse.write. */
export function warehouseAccess(role: Role | null): WarehouseAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'warehouse.write');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
