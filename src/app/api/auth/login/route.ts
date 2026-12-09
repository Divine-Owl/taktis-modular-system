import { NextResponse } from 'next/server';
import { z } from 'zod';
import { login } from '@/core/auth/login';
import { SESSION_COOKIE, SESSION_TTL_SECONDS } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';

const bodySchema = z.object({
  email: z.string().min(3).max(320),
  password: z.string().min(1).max(200),
});

export async function POST(request: Request): Promise<NextResponse> {
  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'invalid_request', message: 'email and password are required' } },
      { status: 400 },
    );
  }

  const result = login(getDatabase(), parsed.data.email, parsed.data.password, {
    userAgent: request.headers.get('user-agent') ?? undefined,
  });

  if (!result.ok) {
    const status = result.reason === 'locked' ? 423 : 401;
    return NextResponse.json(
      { error: { code: result.reason, message: result.reason === 'locked' ? 'account locked' : 'invalid credentials' } },
      { status },
    );
  }

  const response = NextResponse.json({
    ok: true,
    user: { id: result.user.id, name: result.user.name, role: result.user.role },
  });
  response.cookies.set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: new URL(request.url).protocol === 'https:',
    maxAge: SESSION_TTL_SECONDS,
  });
  return response;
}
