import { describe, expect, it } from 'vitest';
import { loopbackRequestAllowed, sseListenerAllowed, sseRequestAuthorized } from '../src/sse-auth';

describe('MCP SSE authentication', () => {
  it('refuses a public listener with no token', () => {
    expect(sseListenerAllowed('0.0.0.0', undefined)).toBe(false);
    expect(sseListenerAllowed('0.0.0.0', 'short')).toBe(false);
    expect(sseListenerAllowed('127.0.0.1', undefined)).toBe(true);
    expect(sseListenerAllowed('0.0.0.0', 'sse-listener-token')).toBe(true);
  });

  it('requires the bearer token on a public listener', () => {
    const token = 'sse-listener-token';
    expect(sseRequestAuthorized(undefined, token, '0.0.0.0')).toBe(false);
    expect(sseRequestAuthorized('Bearer wrong-token-value', token, '0.0.0.0')).toBe(false);
    expect(sseRequestAuthorized(`Bearer ${token}`, token, '0.0.0.0')).toBe(true);
  });
});

describe('MCP loopback DNS-rebinding guard', () => {
  it('rejects a rebinding Host or a foreign Origin on a loopback bind', () => {
    expect(loopbackRequestAllowed({ host: 'attacker.example:3333' }, '127.0.0.1')).toBe(false);
    expect(loopbackRequestAllowed({}, '127.0.0.1')).toBe(false);
    expect(
      loopbackRequestAllowed(
        { host: '127.0.0.1:3333', origin: 'https://attacker.example' },
        '127.0.0.1'
      )
    ).toBe(false);
    expect(loopbackRequestAllowed({ host: '127.0.0.1:3333', origin: 'null' }, '127.0.0.1')).toBe(
      false
    );
  });

  it('accepts legitimate loopback requests', () => {
    expect(loopbackRequestAllowed({ host: '127.0.0.1:3333' }, '127.0.0.1')).toBe(true);
    expect(loopbackRequestAllowed({ host: 'localhost:3333' }, 'localhost')).toBe(true);
    expect(loopbackRequestAllowed({ host: '[::1]:3333' }, '::1')).toBe(true);
    expect(
      loopbackRequestAllowed(
        { host: 'localhost:3333', origin: 'http://localhost:6274' },
        '127.0.0.1'
      )
    ).toBe(true);
  });

  it('leaves token-protected non-loopback listeners to the bearer check', () => {
    expect(loopbackRequestAllowed({ host: 'mcp.example.com' }, '0.0.0.0')).toBe(true);
  });
});

describe('MCP HTTP server rejects rebinding requests end to end', () => {
  it('returns 403 for a foreign Host and serves /health for loopback', async () => {
    const { createMcpHttpServer } = await import('../src/index');
    const server = createMcpHttpServer({ client: {} as never, host: '127.0.0.1' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const http = await import('node:http');
    const get = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/health', headers }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          })
          .on('error', reject);
      });
    try {
      expect(await get({ Host: `attacker.example:${port}` })).toBe(403);
      expect(await get({ Host: `127.0.0.1:${port}`, Origin: 'https://attacker.example' })).toBe(
        403
      );
      expect(await get({ Host: `127.0.0.1:${port}` })).toBe(200);
    } finally {
      server.close();
    }
  });
});

describe('MCP streamable /mcp authentication', () => {
  it('returns 401 without a bearer token on a public bind, same as /sse', async () => {
    const { createMcpHttpServer } = await import('../src/index');
    const token = 'sse-listener-token';
    const server = createMcpHttpServer({
      client: {} as never,
      host: '0.0.0.0',
      sseToken: token,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const http = await import('node:http');
    const post = (path: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, path, method: 'POST', headers },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on('error', reject);
        req.end('{}');
      });
    const get = (path: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path, headers }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          })
          .on('error', reject);
      });
    try {
      expect(await post('/mcp')).toBe(401);
      expect(await post('/mcp', { Authorization: 'Bearer wrong-token-value' })).toBe(401);
      expect(await get('/sse')).toBe(401);
    } finally {
      server.close();
    }
  });
});
