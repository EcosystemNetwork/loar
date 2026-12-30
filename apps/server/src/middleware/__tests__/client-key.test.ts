import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

/** Load the limiter with the given proxy setting (it is read once, at import). */
async function makeApp(trustProxy: string, max = 2) {
  vi.stubEnv('REDIS_URL', '');
  vi.stubEnv('TRUST_PROXY', trustProxy);
  const { rateLimiter, getClientKey } = await import('../rate-limit');
  const app = new Hono();
  app.get('/key', (c) => c.text(getClientKey(c)));
  app.use('/limited', rateLimiter({ windowMs: 60_000, max, name: 'test' }));
  app.get('/limited', (c) => c.text('ok'));
  return app;
}

const via = (visitor: string, proxy: string) => ({
  'x-real-ip': visitor,
  'x-forwarded-for': `${visitor}, ${proxy}`,
});

describe('getClientKey', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllEnvs());

  it('gives visitors behind the same proxy separate limits', async () => {
    const app = await makeApp('true');
    const hit = (visitor: string) =>
      app.request('/limited', { headers: via(visitor, '100.64.0.2') });
    await hit('198.51.100.1');
    await hit('198.51.100.1');
    expect((await hit('198.51.100.1')).status).toBe(429);
    expect((await hit('198.51.100.2')).status).toBe(200);
  });

  it('keeps one limit for a visitor who arrives through different proxies', async () => {
    const app = await makeApp('true');
    const hit = (proxy: string) =>
      app.request('/limited', { headers: via('198.51.100.1', proxy) });
    await hit('100.64.0.2');
    await hit('100.64.0.3');
    expect((await hit('100.64.0.4')).status).toBe(429);
  });

  it('accepts IPv6 visitors', async () => {
    const app = await makeApp('true');
    const res = await app.request('/key', { headers: via('2001:db8::1', '100.64.0.2') });
    expect(await res.text()).toBe('2001:db8::1');
  });

  it('falls back to the last x-forwarded-for entry when x-real-ip is missing or invalid', async () => {
    const app = await makeApp('true');
    const xff = { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' };
    expect(await (await app.request('/key', { headers: xff })).text()).toBe('198.51.100.7');
    const bad = { ...xff, 'x-real-ip': 'not-an-ip' };
    expect(await (await app.request('/key', { headers: bad })).text()).toBe('198.51.100.7');
  });

  it('ignores both headers when no proxy is trusted', async () => {
    const app = await makeApp('false');
    const res = await app.request('/key', { headers: via('198.51.100.1', '100.64.0.2') });
    expect(await res.text()).toBe('unknown-shared');
  });
});
