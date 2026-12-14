export interface CsrfFailure {
  status: 403;
  code: 'forbidden';
  message: string;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostOf(request: Request): string {
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = request.headers.get('x-forwarded-host');
    if (forwarded) return forwarded.split(',')[0]?.trim() ?? '';
  }
  return request.headers.get('host') ?? new URL(request.url).host;
}

/**
 * Cookie-authenticated writes must come from the same host. SameSite=Lax is the
 * first line; this rejects a mismatched Origin, Referer, or Sec-Fetch-Site that
 * still carries the cookie.
 */
export function checkCsrf(request: Request): CsrfFailure | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;
  const host = hostOf(request);
  const failure: CsrfFailure = { status: 403, code: 'forbidden', message: 'cross-origin request refused' };

  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite === 'cross-site') return failure;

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
