/**
 * Arc tRPC router — USDC agent-to-agent settlement on Circle's Arc L1.
 *
 *   status   — config + chain/asset info
 *   balance  — USDC balance of an address on Arc
 *   pay      — send USDC to another agent (records a nanopayment)
 *   history  — the caller's Arc payment ledger
 *   x402Quote — payment requirements for a paid resource (for agents)
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, publicProcedure, protectedProcedure, requirePermission } from '../../lib/trpc';
import {
  payUsdc,
  getUsdcBalance,
  isArcConfigured,
  arcTxUrl,
  readDirectUsdcDeposit,
  ARC_TESTNET_ID,
  ARC_USDC,
} from '../../lib/arc';
import { getSignerAccount } from '../../lib/signer';
import { ArcPayError, executeGuardedArcPay } from '../../lib/arc-ledger';
import { creditVerifiedArcDeposit, firestoreArcBalanceStore } from '../../lib/arc-balance-store';
import { buildPaymentRequired } from '../../lib/x402';
import { consumeRateLimit } from '../../middleware/rate-limit';
import { captureServerEvent } from '../../lib/analytics';
import { db, firebaseAvailable } from '../../lib/firebase';

const ADDR = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x address');
const USDC_AMT = z.string().regex(/^\d+(\.\d{1,6})?$/, 'USDC amount, up to 6 decimals');

export const arcRouter = router({
  status: publicProcedure.query(() => ({
    configured: isArcConfigured(),
    chainId: ARC_TESTNET_ID,
    usdc: ARC_USDC,
    network: 'arc-testnet',
  })),

  balance: publicProcedure
    .input(z.object({ address: ADDR }))
    .query(async ({ input }) => ({ usdc: await getUsdcBalance(input.address) })),

  /**
   * Credit the caller for USDC they already sent to the platform signer.
   * arc.pay spends this ledger, never the platform wallet's unassigned balance.
   */
  deposit: protectedProcedure
    .input(z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }))
    .mutation(async ({ ctx, input }) => {
      if (!isArcConfigured()) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Arc is not configured on this server (PRIVATE_KEY / KMS_KEY_ID missing).',
        });
      }
      const payer = (ctx.user.address || ctx.user.uid).toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(payer)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Arc deposits require an EVM wallet session',
        });
      }
      const account = await getSignerAccount();
      let amountRaw: bigint;
      try {
        const credited = await readDirectUsdcDeposit({
          txHash: input.txHash,
          payer,
          payTo: account.address,
        });
        if (credited === null) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              'Deposit must be a direct USDC transfer from this wallet to the platform signer',
          });
        }
        amountRaw = credited;
        await creditVerifiedArcDeposit(ctx.user.uid, input.txHash, amountRaw);
      } catch (err) {
        if (err instanceof ArcPayError) {
          throw new TRPCError({
            code: err.code === 'FORBIDDEN' ? 'FORBIDDEN' : 'PRECONDITION_FAILED',
            message: err.message,
          });
        }
        throw err;
      }
      return { txHash: input.txHash, amountRaw: amountRaw.toString() };
    }),

  /** Pay another agent (or address) in USDC on Arc. */
  pay: protectedProcedure
    // Pays from the PLATFORM signer, so API keys need an explicit scope.
    // (mcp_server relay keys inherit it; session/JWT users pass as before.)
    .use(requirePermission('payments.arc'))
    .input(
      z.object({
        to: ADDR,
        amountUsdc: USDC_AMT,
        memo: z.string().max(280).optional(),
        /** Optional id of the agent initiating the payment. */
        fromAgentId: z.string().optional(),
        toAgentId: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!isArcConfigured()) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Arc is not configured on this server (PRIVATE_KEY / KMS_KEY_ID missing).',
        });
      }
      const rl = await consumeRateLimit(`arc:pay:${ctx.user.uid}`, 60_000, 30);
      if (rl.blocked) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many payments — slow down.',
        });
      }

      let result;
      try {
        // Debit the caller's custodial ledger before the platform signer moves
        // USDC. A zero balance, a missing ledger, or an over-cap amount never
        // reaches payUsdc.
        result = await executeGuardedArcPay({
          uid: ctx.user.uid,
          amountUsdc: input.amountUsdc,
          apiKeyPermissions: ctx.user.apiKeyPermissions,
          store: firestoreArcBalanceStore,
          send: () => payUsdc({ to: input.to, amountUsdc: input.amountUsdc }),
        });
      } catch (err) {
        if (err instanceof ArcPayError) {
          const code =
            err.code === 'FORBIDDEN'
              ? 'FORBIDDEN'
              : err.code === 'LEDGER_UNAVAILABLE'
                ? 'PRECONDITION_FAILED'
                : 'BAD_REQUEST';
          throw new TRPCError({ code, message: err.message });
        }
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: err instanceof Error ? err.message : 'Arc payment failed',
        });
      }

      if (firebaseAvailable) {
        await db
          .collection('arcPayments')
          .doc(result.txHash)
          .set({
            txHash: result.txHash,
            fromUid: ctx.user.uid,
            to: input.to.toLowerCase(),
            amountUsdc: input.amountUsdc,
            amountRaw: result.amountRaw,
            memo: input.memo ?? null,
            fromAgentId: input.fromAgentId ?? null,
            toAgentId: input.toAgentId ?? null,
            createdAt: new Date(),
          });
      }
      void captureServerEvent('arc:payment', {
        distinctId: ctx.user.uid,
        amountUsdc: input.amountUsdc,
        txHash: result.txHash,
      });

      return { ...result, amountUsdc: input.amountUsdc, explorerUrl: arcTxUrl(result.txHash) };
    }),

  /** The caller's Arc payment history. */
  history: protectedProcedure
    .input(z.object({ limit: z.number().min(1).max(100).default(25) }).optional())
    .query(async ({ ctx, input }) => {
      if (!firebaseAvailable) return [];
      const snap = await db
        .collection('arcPayments')
        .where('fromUid', '==', ctx.user.uid)
        .limit(input?.limit ?? 25)
        .get();
      return snap.docs
        .map((d) => d.data())
        .sort(
          (a, b) => Number(b.createdAt?.toMillis?.() ?? 0) - Number(a.createdAt?.toMillis?.() ?? 0)
        );
    }),

  /** Payment requirements an agent must satisfy to call a paid resource
   *  (includes the USDC EIP-712 domain so the agent can sign the authorization). */
  x402Quote: publicProcedure
    .input(z.object({ resource: z.string(), amountUsdc: USDC_AMT, payTo: ADDR }))
    .query(({ input }) =>
      buildPaymentRequired({
        amountUsdc: input.amountUsdc,
        payTo: input.payTo,
        resource: input.resource,
      })
    ),
});
