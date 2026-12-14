import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { healthReport } from '@/core/dashboard/health';
import { getOrCreateInstallId, resolveDataDir } from '@/core/license/install-id';

export async function GET(): Promise<NextResponse> {
  const sqlite = getDatabase();
  let installId: string | undefined;
  try {
    installId = getOrCreateInstallId(sqlite, resolveDataDir(sqlite));
  } catch {
    // Database may be closed or unmigrated; healthReport will report db status.
  }
  const report = healthReport(sqlite, new Date(), installId);
  return NextResponse.json(report, { status: report.ok ? 200 : 503 });
}
