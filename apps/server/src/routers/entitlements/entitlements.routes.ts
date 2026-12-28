/**
 * BYOK Fee-Waiver Entitlement Routes
 *
 * Once unlocked, generations made with a user-supplied provider key
 * (`provider-keys` BYOK) skip the platform credit charge. Signed-in users get it
 * with `redeemCode`: an admin-minted code, single- or multi-use.
 *
 * Admin sub-router exposes `mintCode`, `listCodes`, `revokeCode`.
 *
 * Unlock is account-wide and non-transferable.
 */
import { z } from 'zod';
import { adminProcedure, protectedProcedure, router } from '../../lib/trpc';
import { firebaseAvailable } from '../../lib/firebase';
import {
  EntitlementAlreadyActiveError,
  getEntitlement,
  grantFeeWaiver,
  listCodes,
  mintCode,
  redeemCode,
  revokeCode,
} from '../../services/entitlements';

// ── Router ─────────────────────────────────────────────────────────────

export const entitlementsRouter = router({
  /** Auth-only status — caller's current entitlement state. */
  status: protectedProcedure.query(async ({ ctx }) => {
    const entitlement = firebaseAvailable ? await getEntitlement(ctx.user.uid) : null;
    return {
      byokFeeWaived: Boolean(entitlement?.byokFeeWaived),
      unlockedAt: entitlement?.unlockedAt?.toISOString() ?? null,
      unlockedVia: entitlement?.unlockedVia ?? null,
    };
  }),

  // ── Redeem code ───────────────────────────────────────────────────

  redeemCode: protectedProcedure
    .input(z.object({ code: z.string().min(4).max(40) }))
    .mutation(async ({ ctx, input }) => {
      await redeemCode({ uid: ctx.user.uid, code: input.code });
      return { ok: true };
    }),

  // ── Admin ─────────────────────────────────────────────────────────

  admin: router({
    mintCode: adminProcedure
      .input(
        z.object({
          code: z.string().min(4).max(40).optional(),
          note: z.string().max(280).optional(),
          maxRedemptions: z.number().int().min(1).max(10_000).optional(),
          expiresAt: z
            .string()
            .datetime()
            .optional()
            .transform((v) => (v ? new Date(v) : null)),
        })
      )
      .mutation(async ({ ctx, input }) => {
        return mintCode({
          code: input.code,
          note: input.note,
          maxRedemptions: input.maxRedemptions ?? 1,
          expiresAt: input.expiresAt ?? null,
          createdBy: ctx.user.uid,
        });
      }),

    listCodes: adminProcedure
      .input(z.object({ limit: z.number().int().min(1).max(500).optional() }).optional())
      .query(async ({ input }) => listCodes(input?.limit ?? 100)),

    revokeCode: adminProcedure.input(z.object({ code: z.string() })).mutation(async ({ input }) => {
      await revokeCode(input.code);
      return { ok: true };
    }),

    /** Admin override — grant the waiver without payment (giveaways, comp). */
    grant: adminProcedure
      .input(z.object({ uid: z.string().min(1), note: z.string().max(280).optional() }))
      .mutation(async ({ ctx, input }) => {
        try {
          await grantFeeWaiver({
            uid: input.uid,
            unlockedVia: 'code',
            sourceRef: `admin:${ctx.user.uid}:${input.note ?? ''}`.slice(0, 200),
          });
        } catch (err) {
          if (err instanceof EntitlementAlreadyActiveError) {
            return { ok: true, alreadyActive: true as const };
          }
          throw err;
        }
        return { ok: true, alreadyActive: false as const };
      }),
  }),
});
