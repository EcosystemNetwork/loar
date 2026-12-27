/**
 * Admin Router — read and write platform-wide configuration
 *
 * All fee rates, margins, and platform parameters live in Firestore
 * (`platformConfig/fees`) and are editable here without redeployment.
 *
 * Auth: ADMIN_WALLET env var defines the authorised admin wallet address.
 * Any authenticated user whose address matches ADMIN_WALLET can call these.
 */
import { adminProcedure, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import {
  getPlatformConfig,
  invalidatePlatformConfigCache,
  DEFAULT_PLATFORM_CONFIG,
  type PlatformConfig,
} from '../../services/platformConfig';
import { CARTESIA_FLAGS, type CartesiaConfigKey } from '../../lib/cartesia-flags';
import { sendSlackAlert } from '../../lib/slack';
import { adminCostRouter } from './cost.routes';
import { adminMcpUsageRouter } from './mcpUsage.routes';
import { adminAnalyticsRouter } from './analytics.routes';
import { adminPromptsRouter } from './prompts.routes';

// Kill-switch fields that warrant a Slack alert when flipped.
const ALERT_FIELDS = [
  'generationEnabled',
  'mintingEnabled',
  'purchaseEnabled',
  'registrationEnabled',
  'monthlySpendCapEnabled',
  'showrunnerEnabled',
] as const;
type AlertField = (typeof ALERT_FIELDS)[number];
/** Turning these off isn't an incident. */
const NON_CRITICAL_ALERT_FIELDS = new Set<AlertField>([
  'monthlySpendCapEnabled',
  'showrunnerEnabled',
]);

const configCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('platformConfig');
};
const configAuditCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('platformConfigAudit');
};

/** Firestore document id (content / entity) — no slashes, bounded length. */
const docIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'Invalid id');

// ── Config update schema — every field optional so admins can patch ───────

const configPatchSchema = z.object({
  fiatMargin: z.number().min(1).max(3).optional(),
  loarMargin: z.number().min(1).max(3).optional(),
  loarCreditBonusFraction: z.number().min(0).max(1).optional(),
  baseCreditCostUsd: z.number().min(0.001).max(1).optional(),

  universeMintFeeEth: z.number().min(0).optional(),
  mintFeeLpFraction: z.number().min(0).max(1).optional(),
  universeMintCredits: z.number().min(0).optional(),

  marketplacePlatformFeeBps: z.number().int().min(0).max(5000).optional(), // max 50%

  collabPlatformFeeBps: z.number().int().min(0).max(5000).optional(),
  subscriptionPlatformFeeBps: z.number().int().min(0).max(5000).optional(),
  nftPlatformFeeBps: z.number().int().min(0).max(5000).optional(),

  affiliateReferrerLoar: z.number().min(0).optional(),
  affiliateNewUserLoar: z.number().min(0).optional(),

  // Feature kill switches — flip to false to instantly stop the matching path.
  generationEnabled: z.boolean().optional(),
  mintingEnabled: z.boolean().optional(),
  purchaseEnabled: z.boolean().optional(),
  registrationEnabled: z.boolean().optional(),

  // Cartesia voice features (lib/cartesia-flags.ts), all off by default.
  ...(Object.fromEntries(
    Object.values(CARTESIA_FLAGS).map((key) => [key, z.boolean().optional()])
  ) as Record<CartesiaConfigKey, z.ZodOptional<z.ZodBoolean>>),
  // Deepgram voice features — see PlatformConfig.
  voiceDictationEnabled: z.boolean().optional(),
  characterTalkEnabled: z.boolean().optional(),
  draftVoicesEnabled: z.boolean().optional(),
  sharedDeepgramKeyEnabled: z.boolean().optional(),
  // AI showrunner on Nebius Token Factory.
  showrunnerEnabled: z.boolean().optional(),

  // Per-wallet monthly spend cap (measured in credits across a rolling 30 days).
  monthlySpendCapEnabled: z.boolean().optional(),
  monthlySpendCapCredits: z.number().int().min(0).max(1_000_000).optional(),

  // Every universe on the homepage, in display order: EVM addresses, Solana
  // ids or off-chain `fun_…` ids. Empty array = homepage shows no universes.
  featuredUniverseIds: z.array(docIdSchema).max(10).optional(),

  // Per-page featured slots — see PlatformConfig. Empty / '' = automatic pick.
  featuredDiscoverContentIds: z.array(docIdSchema).max(6).optional(),
  featuredVideoContentIds: z.array(docIdSchema).max(12).optional(),
  featuredWikiEntityId: z.union([docIdSchema, z.literal('')]).optional(),
  featuredTokenAddress: z
    .union([z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Invalid token address'), z.literal('')])
    .optional(),
});

// ── Router ────────────────────────────────────────────────────────────────

export const adminRouter = router({
  // ── Cost & margin visibility (all paid provider calls) ───────────
  cost: adminCostRouter,

  // ── MCP agent integration observability ──────────────────────────
  // See docs/prd-mcp-integration.md §3
  mcpUsage: adminMcpUsageRouter,

  // ── Site-wide analytics (users, signups, engagement) ──────────────
  analytics: adminAnalyticsRouter,

  // ── Platform prompt corpus (every user-submitted generation prompt) ─
  prompts: adminPromptsRouter,

  // ── Read current config ───────────────────────────────────────────

  getConfig: adminProcedure.query(async () => {
    return getPlatformConfig();
  }),

  getConfigDefaults: adminProcedure.query(async () => {
    return DEFAULT_PLATFORM_CONFIG;
  }),

  /** Whether the server has a Nebius key; the showrunner switch does nothing without one. */
  getShowrunnerStatus: adminProcedure.query(() => ({
    configured: Boolean(process.env.NEBIUS_API_KEY),
  })),

  // ── Patch individual fields ───────────────────────────────────────

  updateConfig: adminProcedure.input(configPatchSchema).mutation(async ({ input, ctx }) => {
    if (Object.keys(input).length === 0) throw new Error('No fields to update');

    const current = await getPlatformConfig();
    const updated = { ...current, ...input, updatedAt: new Date(), updatedBy: ctx.user.uid };

    await configCol().doc('fees').set(updated, { merge: true });

    // Audit trail
    await configAuditCol().add({
      changes: input,
      previousValues: Object.fromEntries(Object.keys(input).map((k) => [k, (current as any)[k]])),
      changedBy: ctx.user.uid,
      changedAt: new Date(),
    });

    invalidatePlatformConfigCache();

    // Fire a Slack alert when a kill-switch or the spend-cap toggle flips.
    // Only report fields whose NEW value differs from the old one — a PATCH
    // can include a field without changing it (e.g. resending the same
    // value from the admin UI).
    const flips: Array<{ field: AlertField; from: unknown; to: unknown }> = [];
    for (const field of ALERT_FIELDS) {
      if (field in input) {
        const before = (current as PlatformConfig)[field];
        const after = (input as Record<string, unknown>)[field];
        if (before !== after) flips.push({ field, from: before, to: after });
      }
    }
    if (flips.length > 0) {
      const critical = flips.some((f) => f.to === false && !NON_CRITICAL_ALERT_FIELDS.has(f.field));
      void sendSlackAlert({
        title: critical
          ? `Kill switch flipped OFF: ${flips.map((f) => f.field).join(', ')}`
          : `Platform config toggles changed: ${flips.map((f) => f.field).join(', ')}`,
        body:
          `Changed by \`${ctx.user.uid}\`.\n` +
          `Effect propagates server-wide within ~60s (platformConfig cache TTL).`,
        fields: flips.map((f) => ({
          label: f.field,
          value: `\`${String(f.from)}\` → \`${String(f.to)}\``,
        })),
        severity: critical ? 'critical' : 'warn',
      });

      // PostHog: separate event per flipped field so funnels can scope.
      void import('../../lib/analytics').then(({ captureServerEvent }) => {
        for (const f of flips) {
          captureServerEvent('admin:kill_switch_flipped', {
            distinctId: ctx.user.uid,
            field: f.field,
            from: String(f.from),
            to: String(f.to),
            critical,
          });
        }
      });
    }

    return { ok: true, config: updated };
  }),

  // ── Reset to defaults ─────────────────────────────────────────────

  resetConfig: adminProcedure.mutation(async ({ ctx }) => {
    const current = await getPlatformConfig();
    const reset = { ...DEFAULT_PLATFORM_CONFIG, updatedAt: new Date(), updatedBy: ctx.user.uid };

    await configCol().doc('fees').set(reset);

    await configAuditCol().add({
      changes: DEFAULT_PLATFORM_CONFIG,
      previousValues: current,
      action: 'reset_to_defaults',
      changedBy: ctx.user.uid,
      changedAt: new Date(),
    });

    invalidatePlatformConfigCache();

    return { ok: true, config: reset };
  }),

  // ── Abuse flags (anomaly-detector output) ─────────────────────────

  listAbuseFlags: adminProcedure
    .input(
      z.object({
        status: z.enum(['open', 'dismissed', 'confirmed']).optional(),
        limit: z.number().min(1).max(100).default(50),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      const col = db.collection('abuseFlags');
      let query = col.orderBy('lastDetectedAt', 'desc');
      if (input.status) query = query.where('status', '==', input.status) as typeof query;
      if (input.cursor) {
        const cursorDoc = await col.doc(input.cursor).get();
        if (cursorDoc.exists) query = query.startAfter(cursorDoc);
      }
      const snap = await query.limit(input.limit).get();
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const nextCursor =
        snap.docs.length === input.limit ? snap.docs[snap.docs.length - 1].id : undefined;
      return { items, nextCursor };
    }),

  updateAbuseFlag: adminProcedure
    .input(
      z.object({
        id: z.string().min(1),
        status: z.enum(['dismissed', 'confirmed']),
        note: z.string().max(1000).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const ref = db.collection('abuseFlags').doc(input.id);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Flag not found');
      await ref.update({
        status: input.status,
        resolvedBy: ctx.user.uid,
        resolvedAt: new Date().toISOString(),
        resolutionNote: input.note ?? null,
      });
      return { ok: true };
    }),

  // ── DMCA § 512(g) counter-notice putback management ───────────────

  /** List counter-notices by status — default: pending ones in the hold window. */
  listCounterNotices: adminProcedure
    .input(
      z.object({
        status: z
          .enum(['pending', 'putback_complete', 'rejected', 'court_action_filed'])
          .optional(),
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ input }) => {
      let q = db.collection('counterNotices').orderBy('createdAt', 'desc');
      if (input.status) q = q.where('status', '==', input.status) as typeof q;
      const snap = await q.limit(input.limit).get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /**
   * Claimant filed a court action — freeze the auto-putback timer so the
   * content stays down. Call before the hold period expires.
   */
  markCourtAction: adminProcedure
    .input(
      z.object({
        takedownId: z.string().min(1),
        caseReference: z.string().min(1).max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date().toISOString();
      const tdRef = db.collection('takedownRequests').doc(input.takedownId);
      const tdDoc = await tdRef.get();
      if (!tdDoc.exists) throw new Error('Takedown not found');

      await tdRef.update({
        status: 'court_action_filed',
        courtActionReference: input.caseReference,
        courtActionMarkedBy: ctx.user.uid,
        courtActionMarkedAt: now,
      });

      await db.collection('contentAuditLog').add({
        contentId: (tdDoc.data() as { contentId?: string }).contentId ?? null,
        action: 'dmca_court_action_noted',
        takedownRequestId: input.takedownId,
        adminUid: ctx.user.uid,
        reason: `Court action filed: ${input.caseReference}. Auto-putback timer frozen.`,
        createdAt: now,
      });

      return { ok: true };
    }),

  /**
   * Run the putback sweep immediately. Useful to clear a backlog after the
   * job has been disabled, or to verify the job's behaviour on staging.
   * Respects the same hold period — won't release counter-notices early.
   */
  runDmcaPutbackSweep: adminProcedure.mutation(async () => {
    const { dmcaPutbackOnce } = await import('../../jobs/dmca-putback');
    return dmcaPutbackOnce();
  }),

  // ── Audit history ─────────────────────────────────────────────────

  getConfigAudit: adminProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(50),
        cursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      let query = configAuditCol().orderBy('changedAt', 'desc');

      // Cursor-based pagination: start after the given document
      if (input.cursor) {
        const cursorDoc = await configAuditCol().doc(input.cursor).get();
        if (cursorDoc.exists) {
          query = query.startAfter(cursorDoc);
        }
      }

      const snapshot = await query.limit(input.limit).get();
      const items = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      const nextCursor =
        snapshot.docs.length === input.limit
          ? snapshot.docs[snapshot.docs.length - 1].id
          : undefined;

      return { items, nextCursor };
    }),
});
