import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkCsrf, secureCookie } from '@/core/auth/csrf';
import { login } from '@/core/auth/login';
import { readCookie } from '@/core/auth/request';
import { deleteSession, SESSION_COOKIE, SESSION_TTL_SECONDS } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';
import { clientIp, consume } from '@/core/http/ratelimit';

const bodySchema = z.object({
  email: z.string().min(3).max(320),
  password: z.string().min(1).max(200),
});

export async function POST(request: Request): Promise<NextResponse> {
  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }
  if (!consume(`login:${clientIp(request)}`, 20, 60_000)) {
    return NextResponse.json({ error: { code: 'rate_limited', message: 'too many login attempts' } }, { status: 429 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'invalid_request', message: 'email and password are required' } },
      { status: 400 },
    );
  }

  const db = getDatabase();
  const result = login(db, parsed.data.email, parsed.data.password, {
    userAgent: request.headers.get('user-agent') ?? undefined,
    ip: clientIp(request),
  });

  if (!result.ok) {
    const status = result.reason === 'locked' ? 423 : 401;
    return NextResponse.json(
      { error: { code: result.reason, message: result.reason === 'locked' ? 'account locked' : 'invalid credentials' } },
      { status },
    );
  }

  const previous = readCookie(request, SESSION_COOKIE);
  if (previous) deleteSession(db, previous);

  const response = NextResponse.json({
    ok: true,
    user: { id: result.user.id, name: result.user.name, role: result.user.role },
  });
  response.cookies.set(SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: secureCookie(request),
    maxAge: SESSION_TTL_SECONDS,
  });
  return response;
}
