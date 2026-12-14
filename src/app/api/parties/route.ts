import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkCsrf } from '@/core/auth/csrf';
import { requirePermission } from '@/core/auth/permissions';
import { writeGuard } from '@/core/license/guard';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { withTx } from '@/core/db/tx';
import {
  createOutboxNotificationPort,
  recordMasterDataChange,
} from '@/core/notifications/staff-master-data-alert';
import { createPartyInTx, listParties } from '@/core/parties/parties';

export const dynamic = 'force-dynamic';

const createPartySchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  type: z.enum(['customer', 'supplier', 'both']).default('customer'),
  phone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  doNotContact: z.boolean().optional(),
});

export async function GET(request: Request): Promise<NextResponse> {
  const user = currentUser(request);
  if (!user) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'login required' } }, { status: 403 });
  }
  const guard = requirePermission(user.role, 'parties.write');
  if (!guard.ok) {
    return NextResponse.json({ error: { code: guard.code, message: guard.message } }, { status: guard.status });
  }
  return NextResponse.json({ parties: listParties(getDatabase()) });
}

export async function POST(request: Request): Promise<NextResponse> {
  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }
  const user = currentUser(request);
  if (!user) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'login required' } }, { status: 403 });
  }
  const guard = requirePermission(user.role, 'parties.write');
  if (!guard.ok) {
    return NextResponse.json({ error: { code: guard.code, message: guard.message } }, { status: guard.status });
  }
  const writable = writeGuard();
  if (!writable.ok) {
    return NextResponse.json({ error: { code: writable.code, message: writable.message } }, { status: writable.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: { code: 'bad_request', message: 'invalid JSON body' } }, { status: 400 });
  }

  const parsed = createPartySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'bad_request', message: parsed.error.issues[0]?.message ?? 'invalid input' } },
      { status: 400 },
    );
  }

  const sqlite = getDatabase();
  const notifications = createOutboxNotificationPort(sqlite);
  try {
    const result = withTx(sqlite, (tx) => {
      const created = createPartyInTx(tx, parsed.data);
      const actionName = created.party.type === 'customer' ? 'customer_created' : 'supplier_created';
      const label = created.party.type === 'customer' ? 'Pelanggan' : 'Pemasok';
      recordMasterDataChange(sqlite, notifications, tx, {
        actor: user,
        actions: [
          {
            action: actionName,
            entityType: 'party',
            entityId: created.party.id,
            summary: `${label} baru: ${created.party.name}`,
          },
        ],
      });
      return created;
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: { code: 'bad_request', message: error instanceof Error ? error.message : 'failed to create party' } },
      { status: 400 },
    );
  }
}
