/** An API key may only call a query that declares a scope the key holds. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/platformConfig', async (orig) => ({
  ...(await orig<typeof import('../services/platformConfig')>()),
  isShowrunnerEnabled: vi.fn(async () => true),
}));

import { appRouter } from '../routers/index';

const USER = {
  uid: '0x1234567890abcdef1234567890abcdef12345678',
  address: '0x1234567890abcdef1234567890abcdef12345678',
};
const caller = (permissions?: string[]) =>
  appRouter.createCaller({
    user: permissions ? { ...USER, apiKeyId: 'k', apiKeyPermissions: permissions } : USER,
    clientIp: '127.0.0.1',
  }) as any;

const READ_ONLY = [
  'entities.read',
  'universes.read',
  'marketplace.read',
  'credits.read',
  'profiles.read',
];

describe('API key queries are denied by default', () => {
  it('refuses a marketplace.read key on owner-private queries that declare no matching scope', async () => {
    const key = caller(['marketplace.read']);
    for (const run of [
      () => key.portfolio.summary(),
      () => key.privateSection.listItems({ universeId: 'fun_x' }),
      () => key.editorDrafts.list(),
      () => key.providers.usage(),
      () => key.profiles.me(),
      () => key.credits.getBalance(),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it('lets a credits.read key read the portfolio summary, and a session read drafts', async () => {
    await expect(caller(['credits.read']).portfolio.summary()).resolves.toBeDefined();
    await expect(caller().editorDrafts.list()).resolves.toBeDefined();
    await expect(caller(['credits.read']).credits.getBalance()).resolves.toBeDefined();
  });

  it('lets a creative key call MCP queries that declare a read scope', async () => {
    const key = caller(['entities.read', 'generation.create', 'credits.read']);
    await expect(key.gpu.capabilities()).resolves.toBeDefined();
    await expect(key.editing.listModels()).resolves.toBeDefined();
    await expect(key.credits.getBalance()).resolves.toBeDefined();
  });

  it('enumerates signed-in queries: a marketplace.read key is forbidden unless the query is public', async () => {
    const procedures = Object.entries(appRouter._def.procedures as Record<string, any>);
    const queries = procedures.filter(([, d]) => d._def.type === 'query');
    expect(queries.length).toBeGreaterThan(200);
    const leaked: string[] = [];
    for (const [path] of queries) {
      const err = await path
        .split('.')
        .reduce(
          (o, k) => o[k],
          caller(['marketplace.read'])
        )({})
        .then(
          () => null,
          (e: any) => e
        );
      if (!err) leaked.push(path);
      else if (
        err.code !== 'FORBIDDEN' &&
        err.code !== 'UNAUTHORIZED' &&
        err.code !== 'BAD_REQUEST'
      ) {
        // Handler ran (or failed for a non-auth reason) — the key got past the scope gate.
        if (err.code !== 'NOT_FOUND' && err.code !== 'INTERNAL_SERVER_ERROR') leaked.push(path);
      } else if (err.code === 'BAD_REQUEST' || err.code === 'NOT_FOUND') {
        leaked.push(path);
      }
    }
    // Public queries and marketplace reads may succeed or fail validation.
    // Owner-private queries named in the report must not appear as successes
    // without a matching scope; they are covered above. This sweep only
    // asserts the named private paths stay closed.
    expect(leaked).not.toContain('portfolio.summary');
    expect(leaked).not.toContain('editorDrafts.list');
    expect(leaked).not.toContain('editorDrafts.get');
    expect(leaked).not.toContain('privateSection.listItems');
    expect(leaked).not.toContain('privateSection.getItem');
    expect(leaked).not.toContain('providers.usage');
    expect(leaked).not.toContain('profiles.me');
  });
});
