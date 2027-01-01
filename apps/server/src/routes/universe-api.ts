/**
 * REST mirror of the `universeApi` tRPC router for game engines and art tools
 * that would rather not speak tRPC. Same auth (Authorization: Bearer loar_… or
 * X-API-Key), same scopes, same rules: every handler calls the tRPC procedure.
 *
 *   GET    /v1/universes/:id                    access + how to get more
 *   GET    /v1/universes/:id/manifest           ETag / If-None-Match → 304
 *          ?kinds=person,place&assets=0
 *   GET    /v1/universes/:id/production         ?kinds=person&missing=rig,gear&incomplete=1
 *   GET    /v1/universes/:id/entities/:eid
 *   POST   /v1/universes/:id/terms/accept       { termsId }  (assets need accepted terms)
 *   POST   /v1/universes/:id/access-requests    { wantSubmit?, message? }
 *   GET    /v1/universes/:id/submissions        ?status=pending
 *   POST   /v1/universes/:id/submissions        submit body (see docs/universe-api.md)
 *                                               Idempotency-Key header → 200 + Idempotent-Replayed
 *   GET    /v1/universes/:id/submissions/:sid   one submission (poll for review)
 *   DELETE /v1/universes/:id/submissions/:sid   withdraw your own pending submission
 *
 *   GET    /v1/universes/:id/story-points       moments an NPC can be placed at
 *   GET    /v1/universes/:id/npcs               characters the owner offers to games
 *   GET    /v1/universes/:id/characters/:cid/npc   what is missing before a game can use them
 *   POST   /v1/universes/:id/characters/:cid/dialogue  { message?, history?, storyPoint?, situation?, playerId?, actions?, … }
 *   POST   /v1/universes/:id/characters/:cid/quests    { count?, storyPoint?, situation? }
 *   POST   /v1/universes/:id/characters/:cid/barks     { count?, storyPoint?, situation? }
 *   POST   /v1/universes/:id/scenes             { characterIds, topic?, count? }  NPCs talking
 *   POST   /v1/universes/:id/hear               { audioBase64, mimeType, modelId? }  a player's words
 *   GET    /v1/universes/:id/characters/:cid/players/:pid   what they remember of your player
 *   PATCH  /v1/universes/:id/characters/:cid/players/:pid   { facts?, trustChange? }
 *   DELETE /v1/universes/:id/characters/:cid/players/:pid   forget them
 *   POST   /v1/universes/:id/characters/:cid/players/:pid/quests       { quest }  give a quest
 *   PATCH  /v1/universes/:id/characters/:cid/players/:pid/quests/:qid  { progress?, failed? }
 *
 *   GET    /v1/universes/:id/offers             license offers you can take
 *   POST   /v1/universes/:id/licenses           { offerId }  take a free offer
 *   GET    /v1/universes/:id/licenses           your licenses (all, for the owner)
 *   GET    /v1/universes/:id/royalties          your reports (all, for the owner)
 *
 *   POST   /v1/universes/:id/uploads?filename=  raw file body (≤100MB) → { url } for a submission
 *
 *   GET    /v1/universes/:id/webhooks           your webhooks
 *   POST   /v1/universes/:id/webhooks           { url, events? } → includes `secret`, once
 *   PATCH  /v1/universes/:id/webhooks/:wid      { url?, events?, active?, rotateSecret? }
 *   DELETE /v1/universes/:id/webhooks/:wid
 *   POST   /v1/universes/:id/webhooks/:wid/test queue a signed ping
 *
 * Owner actions (review, grants, settings, offers) stay on tRPC.
 */
import { Hono, type Context } from 'hono';
import { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { createContext } from '../lib/context';
import { hasScope } from '../lib/apiKeys';
import { UniverseApiError, reasonOf } from '../services/universe-api/errors';
import { isReplay } from '../services/universe-api/submissions';
import { readCapped, resolveUploadType, storeUpload } from '../services/universe-api/uploads';
import { isOperatorUpload } from '../lib/operator-upload';
import { assertUploadSafe, UploadBlockedError } from '../lib/upload-gate';
import {
  SANDBOX_UPLOAD_MAX_BYTES,
  isSandbox,
  sandboxFileUrl,
} from '../services/universe-api/sandbox';
import { registerScopedMutations } from '../lib/api-key-guard';
import { router } from '../lib/trpc';
import { universeApiRouter } from '../routers/universeApi/universeApi.routes';

const api = router({ universeApi: universeApiRouter });
registerScopedMutations(api);

async function callerFor(c: Context) {
  const ctx = await createContext({ context: c });
  return api.createCaller(ctx as never).universeApi;
}

function fail(c: Context, err: unknown) {
  const reason = reasonOf(err);
  if (err instanceof UniverseApiError) {
    err = new TRPCError({ code: err.code, message: err.message });
  }
  if (err instanceof TRPCError) {
    const status = getHTTPStatusCodeFromError(err) as 400;
    if (err.code === 'SERVICE_UNAVAILABLE') c.header('Retry-After', '5');
    // Zod failures arrive as BAD_REQUEST with the issue list in `cause`.
    const issues =
      err.cause && typeof err.cause === 'object' && 'issues' in err.cause
        ? (err.cause as { issues: unknown }).issues
        : undefined;
    return c.json(
      { error: { code: err.code, ...(reason ? { reason } : {}), message: err.message, issues } },
      status
    );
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

const csv = (v: string | undefined) => {
  const list = v
    ?.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return list?.length ? list : undefined;
};

universeApiRoutes.get('/:id/production', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).production({
        universeId: c.req.param('id'),
        kinds: csv(c.req.query('kinds')) as never,
        missing: csv(c.req.query('missing')) as never,
        incompleteOnly: c.req.query('incomplete') === '1',
      })
    );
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

universeApiRoutes.post('/:id/terms/accept', async (c) => {
  try {
    const body = await jsonBody(c);
    return c.json(
      await (
        await callerFor(c)
      ).acceptTerms({ termsId: body.termsId, universeId: c.req.param('id') } as never)
    );
  } catch (err) {
    return fail(c, err);
  }
});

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
    const header = c.req.header('Idempotency-Key')?.trim();
    if (header && body.idempotencyKey !== undefined && body.idempotencyKey !== header) {
      throw new UniverseApiError(
        'BAD_REQUEST',
        'The Idempotency-Key header and body.idempotencyKey differ. Send one.'
      );
    }
    const created = await (
      await callerFor(c)
    ).submit({
      ...(body as object),
      ...(header ? { idempotencyKey: header } : {}),
      universeId: c.req.param('id'),
    } as never);
    // Same key again: the first submission, unchanged. 200, not 201.
    if (isReplay(created)) {
      c.header('Idempotent-Replayed', 'true');
      return c.json(created, 200);
    }
    return c.json(created, 201);
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.get('/:id/submissions/:submissionId', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).getSubmission({
        universeId: c.req.param('id'),
        submissionId: c.req.param('submissionId'),
      })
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

function getRoute(
  path: string,
  pick: (
    api: Awaited<ReturnType<typeof callerFor>>,
    id: string,
    param: (name: string) => string
  ) => Promise<unknown>
) {
  universeApiRoutes.get(path, async (c) => {
    try {
      const param = (name: string) => c.req.param(name) as string;
      return c.json(await pick(await callerFor(c), param('id'), param));
    } catch (err) {
      return fail(c, err);
    }
  });
}

function postRoute(
  path: string,
  pick: (
    api: Awaited<ReturnType<typeof callerFor>>,
    body: Record<string, unknown>
  ) => Promise<unknown>
) {
  universeApiRoutes.post(path, async (c) => {
    try {
      const body = { ...(await jsonBody(c)), universeId: c.req.param('id') };
      return c.json(await pick(await callerFor(c), body), 201);
    } catch (err) {
      return fail(c, err);
    }
  });
}

getRoute('/:id/story-points', (api, universeId) => api.storyPoints({ universeId }));

getRoute('/:id/npcs', (api, universeId) => api.npcs({ universeId }));

getRoute('/:id/characters/:characterId/npc', (api, universeId, param) =>
  api.npcStatus({ universeId, characterId: param('characterId') })
);

for (const [path, procedure] of [
  ['/:id/characters/:characterId/dialogue', 'npcDialogue'],
  ['/:id/characters/:characterId/quests', 'npcQuests'],
  ['/:id/characters/:characterId/barks', 'npcBarks'],
  ['/:id/scenes', 'npcScene'],
  ['/:id/hear', 'npcHear'],
] as const) {
  universeApiRoutes.post(path, async (c) => {
    try {
      const body = {
        ...(await jsonBody(c)),
        universeId: c.req.param('id'),
        ...(path.includes(':characterId') ? { characterId: c.req.param('characterId') } : {}),
      };
      return c.json(await (await callerFor(c))[procedure](body as never));
    } catch (err) {
      return fail(c, err);
    }
  });
}

const PLAYER = '/:id/characters/:characterId/players/:playerId';
for (const [method, path, procedure] of [
  ['get', PLAYER, 'npcPlayer'],
  ['patch', PLAYER, 'npcRemember'],
  ['delete', PLAYER, 'npcForget'],
  ['post', `${PLAYER}/quests`, 'npcStartQuest'],
  ['patch', `${PLAYER}/quests/:questId`, 'npcReportQuest'],
] as const) {
  universeApiRoutes[method](path, async (c) => {
    try {
      const input = {
        ...(method === 'patch' || method === 'post' ? await jsonBody(c) : {}),
        universeId: c.req.param('id'),
        characterId: c.req.param('characterId'),
        playerId: c.req.param('playerId'),
        ...(path.includes(':questId') ? { questId: c.req.param('questId') } : {}),
      };
      return c.json(await (await callerFor(c))[procedure](input as never));
    } catch (err) {
      return fail(c, err);
    }
  });
}

getRoute('/:id/offers', (api, universeId) => api.listOffers({ universeId }));
getRoute('/:id/licenses', (api, universeId) => api.listLicenses({ universeId }));
getRoute('/:id/royalties', (api, universeId) => api.listRoyaltyReports({ universeId }));
postRoute('/:id/licenses', (api, body) => api.buyLicense(body as never));
postRoute('/:id/webhooks', (api, body) => api.createWebhook(body as never));
getRoute('/:id/webhooks', (api, universeId) => api.listWebhooks({ universeId }));

universeApiRoutes.patch('/:id/webhooks/:webhookId', async (c) => {
  try {
    const body = await jsonBody(c);
    return c.json(
      await (
        await callerFor(c)
      ).updateWebhook({
        ...(body as object),
        universeId: c.req.param('id'),
        webhookId: c.req.param('webhookId'),
      } as never)
    );
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.delete('/:id/webhooks/:webhookId', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).deleteWebhook({ universeId: c.req.param('id'), webhookId: c.req.param('webhookId') })
    );
  } catch (err) {
    return fail(c, err);
  }
});

universeApiRoutes.post('/:id/webhooks/:webhookId/test', async (c) => {
  try {
    return c.json(
      await (
        await callerFor(c)
      ).testWebhook({ universeId: c.req.param('id'), webhookId: c.req.param('webhookId') }),
      202
    );
  } catch (err) {
    return fail(c, err);
  }
});

/**
 * Upload a file too big for `dataBase64`. The body is the file itself; name
 * it with ?filename=. Returns an https `url` to pass to POST …/submissions.
 * Same gate as submitting: universes.submit scope and submit access.
 */
universeApiRoutes.post('/:id/uploads', async (c) => {
  try {
    const ctx = await createContext({ context: c });
    if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'API key required' });
    if (!hasScope(ctx.user.apiKeyPermissions, 'universes.submit')) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'API key lacks required permission: universes.submit',
      });
    }
    // Check the type and the caller's access before reading the body.
    const type = resolveUploadType(c.req.query('filename'));
    const access = await api.createCaller(ctx as never).universeApi.access({
      universeId: c.req.param('id'),
    });
    if (!access.canSubmit) {
      throw new UniverseApiError(
        'FORBIDDEN',
        'You cannot submit to this universe, so you cannot upload to it.',
        'NO_SUBMIT_ACCESS'
      );
    }
    const lengthHeader = c.req.header('Content-Length');
    const declared = lengthHeader && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
    if (isSandbox(c.req.param('id') as string)) {
      // Checked and hashed, never stored.
      const bytes = await readCapped(c.req.raw.body, declared, SANDBOX_UPLOAD_MAX_BYTES);
      await assertUploadSafe({
        bytes,
        declaredMime: type.mimeType,
        filename: type.filename,
        uploaderUid: ctx.user.uid,
        source: 'universe-api-sandbox-upload',
      });
      const { url, hash } = sandboxFileUrl(bytes, type.filename);
      return c.json({ url, bytes: bytes.length, contentHash: hash, mimeType: type.mimeType }, 201);
    }
    const buffer = await readCapped(c.req.raw.body, declared);
    const stored = await storeUpload(
      { uid: ctx.user.uid, address: ctx.user.address ?? null },
      { buffer, ...type, operatorOwned: isOperatorUpload(ctx.user) }
    );
    return c.json(stored, 201);
  } catch (err) {
    if (err instanceof UploadBlockedError) {
      return c.json(
        { error: { code: err.code, message: err.message } },
        err.code === 'CSAM_BLOCKED' ? 422 : 503
      );
    }
    return fail(c, err);
  }
});
