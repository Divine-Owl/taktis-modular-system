import { NextResponse } from 'next/server';
import { moduleRegistry } from '@/core/modules/registry';

export async function GET() {
  return NextResponse.json({
    status: 'ok',
    core: '03 Web, API & TAKTIS Core',
    enabledModules: moduleRegistry.getEnabledModules(),
  });
}
