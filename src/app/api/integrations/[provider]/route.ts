import { NextResponse } from 'next/server';
import { checkCsrf } from '@/core/auth/csrf';
import { currentUser } from '@/core/auth/request';
import { requirePermission } from '@/core/auth/permissions';
import { getDatabase } from '@/core/db/runtime';
import { getIntegration, getMaskedCredentials, rotateCredentials, saveCredentials } from '@/core/integrations/credentials';
import { writeGuard } from '@/core/license/guard';

async function guard(request: Request) {
  if (request.method !== 'GET') {
    const csrf = checkCsrf(request);
    if (csrf) {
      return { error: NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status }) };
    }
  }
  const user = currentUser(request);
  if (!user) return { error: NextResponse.json({ error: { code: 'forbidden' } }, { status: 403 }) };
  const permission = requirePermission(user.role, 'settings.write');
  if (!permission.ok) {
    return { error: NextResponse.json({ error: { code: permission.code, message: permission.message } }, { status: permission.status }) };
  }
  return { user };
}

function writable(): NextResponse | null {
  const check = writeGuard();
  if (check.ok) return null;
  return NextResponse.json({ error: { code: check.code, message: check.message } }, { status: check.status });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const checked = await guard(request);
  if (checked.error) return checked.error;
  const { provider } = await context.params;
  const row = getIntegration(getDatabase(), provider);
  return NextResponse.json({
    provider,
    status: row?.status ?? 'unconfigured',
    lastCheckAt: row?.last_check_at ?? null,
    credentials: getMaskedCredentials(getDatabase(), provider),
  });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const checked = await guard(request);
  if (checked.error) return checked.error;
  const readOnly = writable();
  if (readOnly) return readOnly;
  const { provider } = await context.params;
  const body = (await request.json().catch(() => null)) as { credentials?: Record<string, string> } | null;
  if (!body?.credentials || Object.keys(body.credentials).length === 0) {
    return NextResponse.json({ error: { code: 'invalid_request' } }, { status: 400 });
  }
  saveCredentials(getDatabase(), provider, body.credentials);
  return NextResponse.json({ provider, status: 'ok', credentials: getMaskedCredentials(getDatabase(), provider) });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const checked = await guard(request);
  if (checked.error) return checked.error;
  const readOnly = writable();
  if (readOnly) return readOnly;
  const { provider } = await context.params;
  const body = (await request.json().catch(() => null)) as { credentials?: Record<string, string> } | null;
  if (!body?.credentials) {
    return NextResponse.json({ error: { code: 'invalid_request' } }, { status: 400 });
  }
  const result = await rotateCredentials(getDatabase(), provider, body.credentials, (candidate) =>
    Object.values(candidate).every((value) => value.trim() !== ''),
  );
  return NextResponse.json(result, { status: result.rotated ? 200 : 422 });
}
