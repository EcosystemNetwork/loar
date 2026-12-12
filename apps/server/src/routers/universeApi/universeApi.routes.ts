/**
 * Universe API for game developers and artists. See docs/universe-api.md.
 *
 * Read a universe as one versioned manifest (canon, relations, house style,
 * 3D models, rigs, animation clips, reference sheets, audio), submit work for
 * the owner to review, and, as the owner, review submissions and decide who
 * gets in.
 *
 * Scopes: reads need `universes.read`; requesting access, submitting, and
 * withdrawing need `universes.submit`; owner actions need `universes.manage`.
 * Session (cookie / JWT) callers are unscoped, as everywhere else.
 * The REST mirror lives at /v1/universes (routes/universe-api.ts).
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasScope } from '../../lib/apiKeys';
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import {
  CREATOR_KINDS,
  ENTITY_KINDS,
  REFERENCE_SLOTS,
  type EntityKind,
  type ReferenceSlot,
} from '../entities/entities.types';
import {
  GRANT_PERMISSIONS,
  peekUniverseAccess,
  resolveUniverseAccess,
  type Caller,
} from '../../services/universe-api/access';
import { UniverseApiError } from '../../services/universe-api/errors';
import {
  listGrants,
  requestGrant,
  revokeGrant,
  updateSettings,
  upsertGrant,
} from '../../services/universe-api/grants';
import { loadManifest, loadManifestEntity } from '../../services/universe-api/manifest';
import {
  AUDIO_ROLES,
  SUBMISSION_KINDS,
  listSubmissions,
  reviewSubmission,
  submit,
  withdrawSubmission,
} from '../../services/universe-api/submissions';

const creatorKinds = CREATOR_KINDS as unknown as [EntityKind, ...EntityKind[]];
const allKinds = ENTITY_KINDS as unknown as [EntityKind, ...EntityKind[]];
const slots = REFERENCE_SLOTS as unknown as [ReferenceSlot, ...ReferenceSlot[]];
const universeId = z.string().min(1).max(200);

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UniverseApiError) {
      throw new TRPCError({ code: err.code, message: err.message });
    }
    throw err;
  }
}

function asCaller(user: { uid: string; address?: string | null }): Caller {
  return { uid: user.uid, address: user.address ?? null };
}

async function requireOwner(id: string, user: Caller) {
  const resolved = await resolveUniverseAccess(id, user);
  if (!resolved.access.canManage) {
    throw new UniverseApiError('FORBIDDEN', 'Only the universe owner can do this');
  }
  return resolved;
}

const readProcedure = protectedProcedure.use(requirePermission('universes.read'));
const submitProcedure = protectedProcedure.use(requirePermission('universes.submit'));
const manageProcedure = protectedProcedure.use(requirePermission('universes.manage'));

export const submitInputSchema = z
  .object({
    universeId,
    kind: z.enum(SUBMISSION_KINDS),
    url: z.string().url().max(2000).optional(),
    dataBase64: z.string().max(17_000_000).optional(),
    filename: z.string().min(1).max(200).optional(),
    mimeType: z.string().min(1).max(100).optional(),
    entityId: z.string().min(1).max(200).optional(),
    proposedEntity: z
      .object({
        name: z.string().min(1).max(200),
        kind: z.enum(creatorKinds),
        description: z.string().min(1).max(8000),
      })
      .optional(),
    referenceSlot: z.enum(slots).optional(),
    audioRole: z.enum(AUDIO_ROLES).optional(),
    title: z.string().min(1).max(200),
    notes: z.string().max(4000).optional(),
    credit: z.string().min(1).max(120).optional(),
    rights: z.enum(['original', 'licensed']),
  })
  .refine((v) => !(v.url && v.dataBase64), { message: 'Send url or dataBase64, not both' });

export const universeApiRouter = router({
  /**
   * What the caller can do in this universe, and how to get more. Works for
   * callers with no access yet, as long as the universe is not private.
   */
  access: readProcedure.input(z.object({ universeId })).query(({ ctx, input }) =>
    run(async () => {
      const r = await peekUniverseAccess(input.universeId, asCaller(ctx.user));
      return {
        universeId: r.id,
        name: String(r.data.name ?? ''),
        ...r.access,
        settings: r.access.canManage ? r.settings : undefined,
        howToGetAccess:
          r.access.level === 'none' || !r.access.canSubmit
            ? {
                requestGrant: 'universeApi.requestAccess',
                licenseOffers: 'contentLicensing.getByUniverse',
              }
            : null,
      };
    })
  ),

  /** The whole universe as one JSON document. Cache by `version`. */
  manifest: readProcedure
    .input(
      z.object({
        universeId,
        kinds: z.array(z.enum(allKinds)).max(30).optional(),
        includeAssets: z.boolean().optional(),
      })
    )
    .query(({ ctx, input }) =>
      run(async () => {
        const r = await resolveUniverseAccess(input.universeId, asCaller(ctx.user));
        return loadManifest({
          universeId: r.id,
          universe: r.data,
          access: r.access,
          kinds: input.kinds,
          includeAssets: input.includeAssets,
        });
      })
    ),

  entity: readProcedure
    .input(z.object({ universeId, entityId: z.string().min(1).max(200) }))
    .query(({ ctx, input }) =>
      run(async () => {
        const r = await resolveUniverseAccess(input.universeId, asCaller(ctx.user));
        return loadManifestEntity({ universeId: r.id, entityId: input.entityId, access: r.access });
      })
    ),

  /** Ask the owner for a grant. The owner approves with `setGrant`. */
  requestAccess: submitProcedure
    .input(
      z.object({
        universeId,
        wantSubmit: z.boolean().default(true),
        message: z.string().max(2000).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        if (r.access.level === 'owner' || r.access.level === 'team') {
          throw new UniverseApiError('BAD_REQUEST', 'You already have full access');
        }
        return requestGrant(r.id, user, input);
      })
    ),

  submit: submitProcedure.input(submitInputSchema).mutation(({ ctx, input }) =>
    run(async () => {
      const user = asCaller(ctx.user);
      const r = await resolveUniverseAccess(input.universeId, user);
      if (!r.access.canSubmit) {
        throw new UniverseApiError(
          'FORBIDDEN',
          'You can read this universe but not submit to it. Ask the owner with universeApi.requestAccess.'
        );
      }
      const { universeId: _u, ...rest } = input;
      return submit(r.id, user, r.access.level, rest);
    })
  ),

  /** Owners see every submission; everyone else sees their own. */
  listSubmissions: protectedProcedure
    .input(
      z.object({
        universeId,
        status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
    )
    .query(({ ctx, input }) =>
      run(async () => {
        const perms = ctx.user.apiKeyPermissions;
        const canManageScope = hasScope(perms, 'universes.manage');
        if (!canManageScope && !hasScope(perms, 'universes.submit')) {
          throw new UniverseApiError(
            'FORBIDDEN',
            'API key lacks required permission: universes.submit or universes.manage'
          );
        }
        const user = asCaller(ctx.user);
        const r = await peekUniverseAccess(input.universeId, user);
        return listSubmissions(r.id, user, {
          asReviewer: r.access.canManage && canManageScope,
          status: input.status,
          limit: input.limit,
        });
      })
    ),

  withdrawSubmission: submitProcedure
    .input(z.object({ universeId, submissionId: z.string().min(1).max(200) }))
    .mutation(({ ctx, input }) =>
      run(() => withdrawSubmission(input.universeId, asCaller(ctx.user), input.submissionId))
    ),

  // ── Owner ────────────────────────────────────────────────────────────

  reviewSubmission: manageProcedure
    .input(
      z.object({
        universeId,
        submissionId: z.string().min(1).max(200),
        decision: z.enum(['approve', 'reject']),
        note: z.string().max(2000).optional(),
        setAsPortrait: z.boolean().optional(),
        setAsPrimaryModel: z.boolean().optional(),
        referenceSlot: z.enum(slots).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const { universeId: _u, ...rest } = input;
        return reviewSubmission(r.id, user, rest);
      })
    ),

  /** Create, approve, or change a collaborator's grant. */
  setGrant: manageProcedure
    .input(
      z.object({
        universeId,
        grantee: z.string().min(3).max(100),
        permissions: z.array(z.enum(GRANT_PERMISSIONS)).max(2).default(['read']),
        expiresAt: z.string().datetime().nullable().optional(),
        label: z.string().max(120).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        const { universeId: _u, ...rest } = input;
        return upsertGrant(r.id, user, rest);
      })
    ),

  revokeGrant: manageProcedure
    .input(z.object({ universeId, grantee: z.string().min(3).max(100) }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        const user = asCaller(ctx.user);
        const r = await requireOwner(input.universeId, user);
        return revokeGrant(r.id, user, input.grantee);
      })
    ),

  listGrants: manageProcedure
    .input(z.object({ universeId, status: z.enum(['pending', 'active', 'revoked']).optional() }))
    .query(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        return listGrants(r.id, input.status);
      })
    ),

  updateSettings: manageProcedure
    .input(
      z.object({
        universeId,
        publicRead: z.boolean().optional(),
        publicAssets: z.boolean().optional(),
        openSubmissions: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const r = await requireOwner(input.universeId, asCaller(ctx.user));
        const { universeId: _u, ...patch } = input;
        return updateSettings(r.id, r.data, patch);
      })
    ),
});
