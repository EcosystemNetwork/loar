/**
 * Fixed-window per-IP limiter for the OAuth endpoints.
 * Each gateway instance has its own window. Redis is not required for this
 * coarse brake; the upstream API key limit still applies to tool calls.
 */

export interface RateLimiter {
  allow(key: string): boolean;
}

export function createRateLimiter(options: { windowMs: number; max: number }): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    allow(key: string) {
      const now = Date.now();
      const current = hits.get(key);
      if (!current || now >= current.resetAt) {
        hits.set(key, { count: 1, resetAt: now + options.windowMs });
        return true;
      }
      if (current.count >= options.max) return false;
      current.count += 1;
      return true;
    },
  };
}

export function clientIp(
  headers: { [key: string]: string | string[] | undefined },
  remoteAddress: string | undefined,
  trustProxy: boolean
): string {
  if (trustProxy) {
    const forwarded = headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return remoteAddress || 'unknown';
}
