/**
 * Connect and manage GPUs, and the shared-GPU trial built on them.
 * See docs/own-gpu.md and docs/shared-gpu.md.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { adminProcedure, protectedProcedure, router, sessionProcedure } from '../../lib/trpc';
import {
  cancelSharedJob,
  listSharedJobs,
  offeredModels,
  orderSharedJob,
  sharedJobStatus,
  sharedOrderSchema,
  startingPriceMicros,
  type SharedModelId,
  communityEnabled,
  communityTerms,
  gpuStore,
  hostSharePercent,
  notifyHost,
  shareLimitsSchema,
  TOPUP_USD,
  withTrpcErrors as run,
} from '../../services/gpu-agent';
import { gpuCapabilities } from '../../services/gpu-agent/capabilities';
import { MICROS } from '../../services/gpu-agent/money';
import { getStripe } from '../credits/stripe.routes';

const jobId = z.string().min(1).max(200);
const uid = z.string().min(1).max(200);
const connectCode = z.string().min(10).max(20);

/** New shared-GPU activity stops with the switch; reports and payouts do not. */
function assertEnabled() {
  if (!communityEnabled()) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Shared GPUs are not available yet.' });
  }
}

const adminRouter = router({
  overview: adminProcedure.query(() => run(() => gpuStore().money.adminOverview())),

  /** Every machine, recent jobs, balances and payouts. Read-only. */
  fleet: adminProcedure
    .input(z.object({ jobLimit: z.number().int().min(1).max(500).optional() }).optional())
    .query(async ({ input }) => {
      const { db } = await import('../../lib/firebase');
      if (!db)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Firebase not configured' });
      const { gpuAdminFleet } = await import('../../services/gpu-agent/admin');
      return gpuAdminFleet(db, { jobLimit: input?.jobLimit });
    }),

  updateHost: adminProcedure
    .input(
      z.object({
        uid,
        status: z.enum(['approved', 'suspended']).optional(),
        taxForm: z.boolean().optional(),
        sanctionsCheck: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input: { uid: hostUid, ...change } }) =>
      run(async () => {
        await gpuStore().money.updateHost(hostUid, change, ctx.user.uid);
        if (change.status === 'approved') {
          await notifyHost(hostUid, 'You can now share your GPU. Turn it on in My GPU.');
        } else if (change.status === 'suspended') {
          await notifyHost(hostUid, 'GPU sharing is paused on your account.');
        }
      })
    ),

  grant: adminProcedure
    .input(
      z.object({
        requestId: z.string().uuid(),
        uid,
        cents: z.number().int().min(-50_000).max(50_000),
        note: z.string().min(1).max(200),
      })
    )
    .mutation(({ ctx, input }) =>
      run(() =>
        gpuStore().money.grant(input.requestId, input.uid, input.cents, ctx.user.uid, input.note)
      )
    ),

  resolveReport: adminProcedure
    .input(z.object({ jobId, outcome: z.enum(['refund', 'release']) }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        const hostUid = await gpuStore().money.resolveReport(
          input.jobId,
          input.outcome,
          ctx.user.uid
        );
        await notifyHost(
          hostUid,
          input.outcome === 'refund'
            ? 'A clip you rendered was reported and refunded, so it will not be paid.'
            : 'A clip you rendered was reported, reviewed and found fine. You keep the pay.'
        );
      })
    ),

  recordPayout: adminProcedure
    .input(
      z.object({
        hostUid: uid,
        expectedMicros: z.number().int().positive(),
        reference: z.string().trim().min(3).max(200),
      })
    )
    .mutation(({ ctx, input }) =>
      run(async () => {
        const payout = await gpuStore().money.recordPayout({ ...input, adminUid: ctx.user.uid });
        await notifyHost(
          input.hostUid,
          `We sent you $${(payout.micros / MICROS).toFixed(2)} for ${payout.clips} GPU clips. Reference: ${input.reference}`
        );
        return payout;
      })
    ),
});

export const gpuRouter = router({
  list: protectedProcedure.query(({ ctx }) => run(() => gpuStore().listAgents(ctx.user.uid))),

  /** What the caller's own GPUs can make now, and how to ask for it. For API keys and MCP. */
  capabilities: protectedProcedure.query(({ ctx }) =>
    run(async () => gpuCapabilities(await gpuStore().listAgents(ctx.user.uid)))
  ),

  /** Session only: an API key must not be able to attach a machine that sees prompts. */
  connectRequest: sessionProcedure
    .input(z.object({ code: connectCode }))
    .query(({ input }) => run(() => gpuStore().getConnect(input.code))),

  decideConnect: sessionProcedure
    .input(z.object({ code: connectCode, allow: z.boolean() }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        await gpuStore().decideConnect(ctx.user.uid, input.code, input.allow);
        return { ok: true };
      })
    ),

  remove: sessionProcedure
    .input(z.object({ agentId: z.string().uuid() }))
    .mutation(({ ctx, input }) =>
      run(async () => {
        await gpuStore().removeAgent(ctx.user.uid, input.agentId);
        return { ok: true };
      })
    ),

  /** Everything the My GPU page shows about sharing. */
  sharing: protectedProcedure.query(({ ctx }) =>
    run(async () => {
      const { money } = gpuStore();
      const [wallet, clips, host, earnings, waitingClips] = await Promise.all([
        money.wallet(ctx.user.uid),
        money.paidClips(ctx.user.uid),
        money.hostAccount(ctx.user.uid),
        money.hostEarnings(ctx.user.uid),
        communityEnabled() ? gpuStore().waitingClips() : 0,
      ]);
      return {
        enabled: communityEnabled(),
        hostSharePercent: hostSharePercent(),
        priceMicros: {
          '480p': communityTerms('480p').priceMicros,
          '720p': communityTerms('720p').priceMicros,
        },
        topupUsd: [...TOPUP_USD],
        wallet,
        clips,
        host,
        earnings,
        waitingClips,
      };
    })
  ),

  hostHistory: protectedProcedure.query(({ ctx }) =>
    run(() => gpuStore().money.hostHistory(ctx.user.uid))
  ),

  setLimits: sessionProcedure
    .input(z.object({ agentId: z.string().uuid(), limits: shareLimitsSchema }))
    .mutation(({ ctx, input }) =>
      run(() => gpuStore().setLimits(ctx.user.uid, input.agentId, input.limits))
    ),

  requestHosting: sessionProcedure
    .input(z.object({ contact: z.string().trim().min(3).max(200), acceptTerms: z.literal(true) }))
    .mutation(({ ctx, input }) => {
      assertEnabled();
      return run(() => gpuStore().money.requestHosting(ctx.user.uid, input.contact));
    }),

  setShared: sessionProcedure
    .input(z.object({ agentId: z.string().uuid(), shared: z.boolean() }))
    .mutation(({ ctx, input }) => {
      if (input.shared) assertEnabled();
      return run(() => gpuStore().setShared(ctx.user.uid, input.agentId, input.shared));
    }),

  /** Card top-up. The balance is credited by the Stripe webhook, not here. */
  createTopup: sessionProcedure
    .input(z.object({ usd: z.union([z.literal(5), z.literal(10), z.literal(25)]) }))
    .mutation(async ({ ctx, input }) => {
      assertEnabled();
      const stripe = getStripe();
      if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Card payments are not available yet.',
        });
      }
      const intent = await stripe.paymentIntents.create({
        amount: input.usd * 100,
        currency: 'usd',
        metadata: { kind: 'gpu_topup', userId: ctx.user.uid },
        automatic_payment_methods: { enabled: true },
      });
      return { clientSecret: intent.client_secret };
    }),

  /** Models a creator can order now, whether a GPU is online for each, and from what price. */
  sharedModels: protectedProcedure.query(({ ctx }) =>
    run(async () => {
      if (!communityEnabled()) return { enabled: false, models: [] };
      const online = await gpuStore().onlineWorkflows(ctx.user.uid);
      return {
        enabled: true,
        models: offeredModels().map((m) => ({
          ...m,
          online: online.has(m.id),
          fromMicros: startingPriceMicros(m.id as SharedModelId),
        })),
      };
    })
  ),

  /** Order an image, a song or a clip on a shared GPU. The price is held until it is delivered. */
  orderShared: sessionProcedure.input(sharedOrderSchema).mutation(({ ctx, input }) => {
    assertEnabled();
    return run(() => orderSharedJob(ctx.user.uid, input));
  }),

  sharedOrder: protectedProcedure
    .input(z.object({ id: jobId }))
    .query(({ ctx, input }) => run(() => sharedJobStatus(ctx.user.uid, input.id))),

  sharedOrders: protectedProcedure.query(({ ctx }) => run(() => listSharedJobs(ctx.user.uid))),

  cancelSharedOrder: sessionProcedure
    .input(z.object({ id: jobId }))
    .mutation(({ ctx, input }) => run(() => cancelSharedJob(ctx.user.uid, input.id))),

  reportClip: sessionProcedure
    .input(z.object({ jobId, reason: z.string().trim().min(3).max(500) }))
    .mutation(({ ctx, input }) =>
      run(() => gpuStore().money.reportClip(input.jobId, ctx.user.uid, input.reason))
    ),

  admin: adminRouter,
});
