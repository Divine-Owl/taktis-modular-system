import { isIP } from 'node:net';

/**
 * In-process sliding-window limiter for unauthenticated surfaces (login and
 * inbound webhooks). State is per process, which is the same model as the API
 * key limiter. A multi-process deployment needs a shared store.
 */
const buckets = new Map<string, number[]>();
const MAX_BUCKETS = 10_000;

export function consume(key: string, limit: number, windowMs: number, nowMs = Date.now()): boolean {
  const windowStart = nowMs - windowMs;
  if (buckets.size >= MAX_BUCKETS && !buckets.has(key)) {
    for (const [k, times] of buckets) {
      const recent = times.filter((at) => at > windowStart);
      if (recent.length === 0) buckets.delete(k);
      else buckets.set(k, recent);
      if (buckets.size < MAX_BUCKETS) break;
    }
    if (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
  }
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
  if (process.env.TRUST_PROXY === '0') return 'local';
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first && isIP(first) !== 0) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp && isIP(realIp) !== 0) return realIp;
  return 'local';
}
