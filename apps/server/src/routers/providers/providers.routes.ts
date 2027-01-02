/**
 * Providers Router — BYOK key management + model catalog discovery.
 *
 * Endpoints:
 *   providers.listProviders   — Static list of supported providers + docs URL.
 *   providers.listKeys        — User's keys (fingerprint + status only, no plaintext).
 *   providers.upsertKey       — Add or replace a key. Server tests the key against
 *                               the provider before persisting; bad keys never hit disk.
 *   providers.testKey         — Re-probe a stored key against its provider (catches revoked keys).
 *   providers.setKeyEnabled   — Toggle a stored key on/off without deleting.
 *   providers.deleteKey       — Remove a stored key.
 *   providers.listModels      — Transcription model catalog with `usableByMe` flag
 *                               that accounts for the user's BYOK keys + server pool.
 *   providers.usage           — Recent BYOK-vs-server-pool stats for this user.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { protectedProcedure, requirePermission, router, sessionProcedure } from '../../lib/trpc';
import {
  KNOWN_PROVIDERS,
  KeyVerificationUnavailableError,
  PROVIDER_REGISTRY,
  ProviderKeyNotFoundError,
  isKnownProvider,
  listForUser,
  upsert,
  verifyStored,
  setEnabled,
  remove,
  serverPoolAvailable,
  getByokProviderSet,
  computeModelUsability,
} from '../../services/provider-keys';
import { TRANSCRIPTION_MODELS, getVisibleModels } from '../../services/transcription-models';
import { getCartesiaFeatures } from '../../services/cartesia-features';
import { db } from '../../lib/firebase';
import { getControls, getPerCallCeilings } from '../../services/cost-tracker';
import { VIDEO_MODELS } from '../../services/video-models';
import { IMAGE_MODELS } from '../../services/image-models';
import { AUDIO_MODELS } from '../../services/audio-models';
import { TTS_MODELS } from '../../services/tts-models';
import { LLM_MODELS } from '../../services/llm-models';
import { THREED_MODELS } from '../../services/threed-models';

const providerIdSchema = z.enum(KNOWN_PROVIDERS as [string, ...string[]]);

export const providersRouter = router({
  // ── Static provider catalog ───────────────────────────────────────

  listProviders: protectedProcedure.query(() => {
    return KNOWN_PROVIDERS.map((id) => ({
      id,
      displayName: PROVIDER_REGISTRY[id].displayName,
      apiKeyDocsUrl: PROVIDER_REGISTRY[id].apiKeyDocsUrl,
      serverPoolAvailable: serverPoolAvailable(id),
    }));
  }),

  // ── User key management ───────────────────────────────────────────

  listKeys: sessionProcedure.query(async ({ ctx }) => {
    return listForUser(ctx.user.uid);
  }),

  upsertKey: sessionProcedure
    .input(
      z.object({
        provider: providerIdSchema,
        apiKey: z.string().min(10).max(500),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        return await upsert(ctx.user.uid, input.provider, input.apiKey);
      } catch (err) {
        // Never echo the key — only the provider message.
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'Key upsert failed',
        });
      }
    }),

  testKey: sessionProcedure
    .input(z.object({ provider: providerIdSchema }))
    .mutation(async ({ input, ctx }) => {
      if (!isKnownProvider(input.provider)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown provider' });
      }
      try {
        return await verifyStored(ctx.user.uid, input.provider);
      } catch (err) {
        if (err instanceof ProviderKeyNotFoundError) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'No key on file for this provider' });
        }
        if (err instanceof KeyVerificationUnavailableError) {
          throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: err.message });
        }
        throw err;
      }
    }),

  setKeyEnabled: sessionProcedure
    .input(
      z.object({
        provider: providerIdSchema,
        enabled: z.boolean(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!isKnownProvider(input.provider)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown provider' });
      }
      await setEnabled(ctx.user.uid, input.provider, input.enabled);
      return { ok: true as const };
    }),

  deleteKey: sessionProcedure
    .input(z.object({ provider: providerIdSchema }))
    .mutation(async ({ input, ctx }) => {
      if (!isKnownProvider(input.provider)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown provider' });
      }
      await remove(ctx.user.uid, input.provider);
      return { ok: true as const };
    }),

  // ── Transcription model catalog (capability-aware) ────────────────

  listModels: protectedProcedure.query(async ({ ctx }) => {
    const byokProviders = await getByokProviderSet(ctx.user.uid);
    const { captions: cartesiaOn } = await getCartesiaFeatures();
    const models = getVisibleModels().filter((m) => m.provider !== 'cartesia' || cartesiaOn);
    return models.map((m) => {
      const usability = computeModelUsability(m.provider, byokProviders, m.serverPoolAvailable);
      return {
        id: m.id,
        provider: m.provider,
        displayName: m.displayName,
        shortDescription: m.shortDescription,
        capabilities: {
          wordTimings: m.supportsWordTimings,
          diarize: m.supportsDiarize,
          translate: m.supportsTranslate,
        },
        qualityTier: m.qualityTier,
        speedTier: m.speedTier,
        priceTier: m.priceTier,
        creditCostPerMinute: m.creditCostPerMinute,
        maxAudioMinutes: m.maxAudioMinutes,
        tags: m.tags,
        bestFor: m.bestFor,
        ...usability,
      };
    });
  }),

  // ── Usage summary (last 30 days, BYOK split) ──────────────────────

  usage: protectedProcedure.use(requirePermission('credits.read')).query(async ({ ctx }) => {
    if (!db) return { totalCredits: 0, byokCredits: 0, byProvider: [], windowDays: 30 };
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    // Equality-only query + in-memory window filter: userId+createdAt range
    // needs a composite index that isn't deployed (500'd with
    // FAILED_PRECONDITION). select() keeps the per-doc payload small.
    const snap = await db
      .collection('creditReservations')
      .where('userId', '==', ctx.user.uid)
      .select('provider', 'actualCredits', 'reservedCredits', 'byok', 'createdAt')
      .get();
    const sinceMs = since.getTime();
    const rows = snap.docs
      .map((d) => d.data() as Record<string, unknown>)
      .filter((r) => {
        const c = r.createdAt as { toMillis?: () => number } | string | number | undefined;
        const ms =
          typeof c === 'object' && c?.toMillis
            ? c.toMillis()
            : c
              ? new Date(c as string).getTime()
              : 0;
        return ms >= sinceMs;
      });
    const byProviderMap = new Map<
      string,
      { totalCredits: number; calls: number; byokCalls: number }
    >();
    let totalCredits = 0;
    let byokCredits = 0;
    for (const r of rows) {
      const provider = (r.provider as string) ?? 'unknown';
      const actual = (r.actualCredits as number) ?? (r.reservedCredits as number) ?? 0;
      const byok = !!r.byok;
      totalCredits += actual;
      if (byok) byokCredits += actual;
      const cur = byProviderMap.get(provider) ?? { totalCredits: 0, calls: 0, byokCalls: 0 };
      cur.totalCredits += actual;
      cur.calls += 1;
      if (byok) cur.byokCalls += 1;
      byProviderMap.set(provider, cur);
    }
    return {
      totalCredits,
      byokCredits,
      windowDays: 30,
      byProvider: Array.from(byProviderMap.entries()).map(([provider, stats]) => ({
        provider,
        ...stats,
      })),
    };
  }),

  // ── Health probe ─────────────────────────────────────────────────
  // Single ops endpoint that surfaces registry counts, server-pool key
  // availability per provider, current admin kill-switch state, and the
  // per-call cost ceilings. Used by monitoring + readiness checks so ops
  // can confirm "model matrix is healthy" without scraping logs.

  health: protectedProcedure.query(async () => {
    const controls = await getControls();
    const ceilings = getPerCallCeilings();
    return {
      registries: {
        video: VIDEO_MODELS.length,
        image: IMAGE_MODELS.length,
        audio: AUDIO_MODELS.length,
        transcription: TRANSCRIPTION_MODELS.length,
        tts: TTS_MODELS.length,
        llm: LLM_MODELS.length,
        threed: THREED_MODELS.length,
      },
      providers: KNOWN_PROVIDERS.map((id) => ({
        id,
        serverPoolAvailable: serverPoolAvailable(id),
        paused: controls.pausedProviders.includes(id),
      })),
      controls: {
        pausedProviders: controls.pausedProviders,
        platformDailyCapUsd: controls.caps.platformDailyUsd,
      },
      perCallCeilingsUsd: ceilings,
      ts: new Date().toISOString(),
    };
  }),
});
