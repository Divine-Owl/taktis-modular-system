import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { checkCsrf } from '@/core/auth/csrf';
import { can } from '@/core/auth/permissions';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { addonGate } from '@/core/license/guard';
import { hasAddon } from '@/core/license/license';
import { createBroadcast } from '@/modules/crm/broadcast';
import { requireModuleApi } from '@/core/modules/guard';

export const dynamic = 'force-dynamic';

/** CM-10 add-on: queue one broadcast. Unlicensed means the route is absent. */
export async function POST(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('crm');
  if (blocked) return blocked;
  const gate = addonGate(hasAddon('CM-10'));
  if (!gate.ok) return NextResponse.json({ error: { code: gate.code } }, { status: gate.status });

  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }

  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) return NextResponse.json({ error: { code: 'forbidden' } }, { status: 403 });
  if (!can(session.role, 'crm.write')) {
    return NextResponse.json({ error: { code: 'forbidden' } }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: { code: 'invalid_json' } }, { status: 400 });
  }

  const filter =
    typeof body.filter === 'object' && body.filter !== null ? (body.filter as Record<string, unknown>) : {};
  const result = createBroadcast(db, {
    name: String(body.name ?? ''),
    template: String(body.template ?? ''),
    filter: {
      stage: typeof filter.stage === 'string' ? (filter.stage as never) : undefined,
      tag: typeof filter.tag === 'string' ? filter.tag : undefined,
      limit: typeof filter.limit === 'number' ? filter.limit : undefined,
    },
    actorUserId: session.id,
  });
  if (!result.ok) {
    return NextResponse.json({ error: { code: result.reason, message: result.message } }, { status: 400 });
  }
  return NextResponse.json(
    { broadcastId: result.data.broadcast.id, total: result.data.broadcast.total },
    { status: 201 },
  );
}
