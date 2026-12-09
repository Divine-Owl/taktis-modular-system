import { NextResponse } from 'next/server';
import { getDatabase } from '@/core/db/runtime';
import { healthReport } from '@/core/dashboard/health';

export async function GET(): Promise<NextResponse> {
  const report = healthReport(getDatabase());
  return NextResponse.json(report, { status: report.ok ? 200 : 503 });
}
