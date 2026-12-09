/**
 * In-process sliding-window limiter for unauthenticated surfaces (login and
 * inbound webhooks). State is per process, which is the same model as the API
 * key limiter. A multi-process deployment needs a shared store.
 */
const buckets = new Map<string, number[]>();

export function consume(key: string, limit: number, windowMs: number, nowMs = Date.now()): boolean {
  const windowStart = nowMs - windowMs;
  const hits = (buckets.get(key) ?? []).filter((at) => at > windowStart);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(nowMs);
  buckets.set(key, hits);
  return true;
}

export function resetRateLimits(): void {
  buckets.clear();
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip')?.trim() || 'local';
}
