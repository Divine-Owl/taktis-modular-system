export interface CsrfFailure {
  status: 403;
  code: 'forbidden';
  message: string;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostOf(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-host');
  if (forwarded) return forwarded.split(',')[0]?.trim() ?? '';
  return request.headers.get('host') ?? new URL(request.url).host;
}

/**
 * Cookie-authenticated writes must come from the same host. SameSite=Lax is the
 * first line; this rejects a mismatched Origin or Referer that still carries the
 * cookie. A server-to-server caller with its own token is not covered here; those
 * routes verify a signature or a shared token instead.
 */
export function checkCsrf(request: Request): CsrfFailure | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;
  const host = hostOf(request);
  const failure: CsrfFailure = { status: 403, code: 'forbidden', message: 'cross-origin request refused' };

  const origin = request.headers.get('origin');
  if (origin !== null) {
    if (origin === 'null') return failure;
    try {
      if (new URL(origin).host !== host) return failure;
    } catch {
      return failure;
    }
    return null;
  }

  const referer = request.headers.get('referer');
  if (referer !== null) {
    try {
      if (new URL(referer).host !== host) return failure;
    } catch {
      return failure;
    }
  }
  return null;
}

/** Cookies are secure when the browser reached us over TLS, including via Caddy. */
export function secureCookie(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-proto');
  if (forwarded) return forwarded.split(',')[0]?.trim() === 'https';
  return new URL(request.url).protocol === 'https:';
}
