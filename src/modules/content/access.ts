import { requirePermission, type Role } from '../../core/auth/permissions';

export type ContentAccess =
  | { ok: true; role: Role }
  | { ok: false; status: 403; code: 'forbidden'; message: string };

/** CT pages and API need content.write: owner and staff. */
export function contentAccess(role: Role | null): ContentAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'content.write');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
