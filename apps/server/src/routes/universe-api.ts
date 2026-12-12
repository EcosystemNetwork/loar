/**
 * REST mirror of the `universeApi` tRPC router for game engines and art tools
 * that would rather not speak tRPC. Same auth (Authorization: Bearer loar_… or
 * X-API-Key), same scopes, same rules: every handler calls the tRPC procedure.
 *
 *   GET    /v1/universes/:id                    access + how to get more
 *   GET    /v1/universes/:id/manifest           ETag / If-None-Match → 304
 *          ?kinds=person,place&assets=0
 *   GET    /v1/universes/:id/entities/:eid
 *   POST   /v1/universes/:id/access-requests    { wantSubmit?, message? }
 *   GET    /v1/universes/:id/submissions        ?status=pending
 *   POST   /v1/universes/:id/submissions        submit body (see docs/universe-api.md)
 *   DELETE /v1/universes/:id/submissions/:sid   withdraw your own pending submission
 *
 * Owner actions (review, grants, settings) stay on tRPC.
 */
import { Hono, type Context } from 'hono';
import { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { createContext } from '../lib/context';
import { router } from '../lib/trpc';
import { universeApiRouter } from '../routers/universeApi/universeApi.routes';

const api = router({ universeApi: universeApiRouter });

async function callerFor(c: Context) {
  const ctx = await createContext({ context: c });
  return api.createCaller(ctx as never).universeApi;
}

function fail(c: Context, err: unknown) {
  if (err instanceof TRPCError) {
    const status = getHTTPStatusCodeFromError(err) as 400;
    // Zod failures arrive as BAD_REQUEST with the issue list in `cause`.
    const issues =
      err.cause && typeof err.cause === 'object' && 'issues' in err.cause
        ? (err.cause as { issues: unknown }).issues
        : undefined;
    return c.json({ error: { code: err.code, message: err.message, issues } }, status);
  }
  console.error('[universe-api] unexpected error', err);
  return c.json({ error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal error' } }, 500);
}

export const universeApiRoutes = new Hono();

universeApiRoutes.get('/:id', async (c) => {
  try {
    return c.json(await (await callerFor(c)).access({ universeId: c.req.param('id') }));
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.get('/:id/manifest', async (c) => {
  try {
    const kinds = c.req
      .query('kinds')
      ?.split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    const assetsParam = c.req.query('assets');
    const manifest = await (
      await callerFor(c)
    ).manifest({
      universeId: c.req.param('id'),
      kinds: kinds?.length ? (kinds as never) : undefined,
      includeAssets: assetsParam === undefined ? undefined : assetsParam !== '0',
    });
    // Weak: the body also carries generatedAt and the caller's access block.
    const etag = `W/"${manifest.version}"`;
    c.header('ETag', etag);
    c.header('Cache-Control', 'private, max-age=0, must-revalidate');
    const ifNoneMatch = c.req.header('If-None-Match');
    if (ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
      return c.body(null, 304);
    }
    return c.json(manifest);
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.get('/:id/entities/:entityId', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).entity({ universeId: c.req.param('id'), entityId: c.req.param('entityId') })
    );
  } catch (err) {
    return fail(c, err);
  }
});

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

universeApiRoutes.post('/:id/access-requests', async (c) => {
  try {
    const body = await jsonBody(c);
    return c.json(
      await (
        await callerFor(c)
      ).requestAccess({ ...(body as object), universeId: c.req.param('id') } as never),
      201
    );
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.get('/:id/submissions', async (c) => {
  try {
    const status = c.req.query('status');
    return c.json(
      await (
        await callerFor(c)
      ).listSubmissions({
        universeId: c.req.param('id'),
        status: status as never,
      })
    );
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.post('/:id/submissions', async (c) => {
  try {
    const body = await jsonBody(c);
    return c.json(
      await (
        await callerFor(c)
      ).submit({ ...(body as object), universeId: c.req.param('id') } as never),
      201
    );
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.delete('/:id/submissions/:submissionId', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).withdrawSubmission({
        universeId: c.req.param('id'),
        submissionId: c.req.param('submissionId'),
      })
    );
  } catch (err) {
    return fail(c, err);
  }
});
