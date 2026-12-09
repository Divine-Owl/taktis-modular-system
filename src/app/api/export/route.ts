import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { can } from '@/core/auth/permissions';
import { findSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { withTx } from '@/core/db/tx';
import { createExportPort } from '@/core/export/zip';
import { addonGate } from '@/core/license/guard';
import { hasAddon } from '@/core/license/license';

export const dynamic = 'force-dynamic';

/** CR-20 add-on: a zip download. Unlicensed means the route is absent. */
export async function GET(): Promise<Response> {
  const gate = addonGate(hasAddon('CR-20'));
  if (!gate.ok) return NextResponse.json({ error: { code: gate.code } }, { status: gate.status });

  const db = getDatabase();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = token ? findSession(db, token) : null;
  if (!session) return NextResponse.json({ error: { code: 'forbidden' } }, { status: 403 });
  if (!can(session.role, 'backup.run')) {
    return NextResponse.json({ error: { code: 'forbidden' } }, { status: 403 });
  }

  const port = createExportPort(db);
  const result = withTx(db, (tx) => port.exportZip({ moduleIds: [] }, tx));
  if (!result.ok) {
    return NextResponse.json({ error: { code: 'export_failed', message: result.message } }, { status: 500 });
  }

  return new Response(result.data.bytes as BodyInit, {
    status: 200,
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="taktis-export.zip"',
      'x-checksum-sha256': result.data.checksum,
    },
  });
}
