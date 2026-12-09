import { requirePermission, type Role } from '../../core/auth/permissions';

export type ChatbotAccess = { ok: true; role: Role } | { ok: false; status: 403; code: 'forbidden'; message: string };

/** Inbox pages need chatbot.reply: owner and staff. */
export function chatbotAccess(role: Role | null): ChatbotAccess {
  if (!role) return { ok: false, status: 403, code: 'forbidden', message: 'login required' };
  const guard = requirePermission(role, 'chatbot.reply');
  if (!guard.ok) return { ok: false, status: guard.status, code: guard.code, message: guard.message };
  return { ok: true, role };
}
