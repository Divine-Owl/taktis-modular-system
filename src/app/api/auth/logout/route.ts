import { NextResponse } from 'next/server';
import { checkCsrf, secureCookie } from '@/core/auth/csrf';
import { deleteSession, SESSION_COOKIE } from '@/core/auth/sessions';
import { getDatabase } from '@/core/db/runtime';

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export async function POST(request: Request): Promise<NextResponse> {
  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }
  const token = readCookie(request, SESSION_COOKIE);
  if (token) deleteSession(getDatabase(), token);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: secureCookie(request),
    maxAge: 0,
  });
  return response;
}
