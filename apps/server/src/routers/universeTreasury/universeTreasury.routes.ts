/**
 * Universe Treasury Router — community-funded credit pool per universe
 *
 * Flow:
 *   1. Community funds a universe via subscriptions / token purchases.
 *   2. The universe admin calls `fundPool` to convert treasury funds into
 *      shared credits (uses the same packages as personal credit purchase).
 *   3. Active team members call `credits.spend` with `useUniversePool: true`
 *      to draw from the pool instead of their personal balance.
 *   4. The admin can view the pool balance and full transaction log.
 *
 * Firestore collections:
 *   universeCredits/{universeId}          — shared credit balance
 *   universeCreditTransactions/{autoId}   — full audit trail
 */
import { TRPCError } from '@trpc/server';
import {
  protectedProcedure,
  publicProcedure,
  requirePermission,
  sessionProcedure,
  router,
} from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { createPublicClient, http, parseUnits, type Hash } from 'viem';
import { mainnet, sepolia } from 'viem/chains';
import {
  DEFAULT_PACKAGES,
  buildPackagesFromConfig,
  GENERATION_COSTS,
} from '../credits/credits.routes';
import { verifyStripePayment } from '../credits/stripe.routes';
import { claimTxHash } from '../../services/tx-verify';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../../lib/stripe-payment-claim';
import { canonicalOnchainRef, resolvePaymentChainId } from '../../lib/payment-chains';
import { getMembership } from '../universeTeam/universeTeam.routes';
import { isUniverseAdmin, isUniverseAdminStrict } from '../../lib/safe-admin';

const TREASURY_ADDRESS = (process.env.TREASURY_ADDRESS || '0x') as `0x${string}`;
const LOAR_TOKEN_ADDRESS = (process.env.LOAR_TOKEN_ADDRESS || '0x') as `0x${string}`;
const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' as const;

/**
 * Minimum block confirmations before a treasury payment / revenue deposit can be
 * credited. Closes the reorg gap (audit M3): a fresh (0–1 conf) receipt can be
 * reorged out, so we wait ~6 blocks (mirrors entitlements + credits).
 */
const MIN_CONFIRMATIONS = 6n;

/**
 * Fail-closed confirmation guard for value paths. Throws a clear, retryable
 * error if the tx has fewer than MIN_CONFIRMATIONS confirmations. Per audit M3,
 * an RPC failure reading the latest block is a HARD failure here (throws) — we
 * never credit a tx whose finality we couldn't establish.
 */
async function assertEnoughConfirmations(
  client: ReturnType<typeof getTreasuryChainClient>,
  receipt: { blockNumber: bigint }
): Promise<void> {
  let latestBlock: bigint;
  try {
    latestBlock = await client.getBlockNumber();
  } catch {
    throw new TRPCError({
      code: 'SERVICE_UNAVAILABLE',
      message:
        'Could not confirm transaction finality (RPC error reading latest block). Please retry shortly.',
    });
  }
  const confirmations = latestBlock - receipt.blockNumber;
  if (confirmations < MIN_CONFIRMATIONS) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Transaction has only ${confirmations} confirmation(s); need ≥ ${MIN_CONFIRMATIONS}. Retry shortly.`,
    });
  }
}

function getTreasuryChainClient(chainId?: number) {
  let id: number;
  try {
    id = resolvePaymentChainId(chainId);
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : 'Chain is not accepted for payment',
    });
  }
  if (id === mainnet.id) {
    return createPublicClient({
      chain: mainnet,
      transport: http(process.env.RPC_URL_MAINNET ?? ''),
    });
  }
  if (id !== sepolia.id) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `No payment RPC client for chain ${id}.`,
    });
  }
  return createPublicClient({
    chain: sepolia,
    transport: http(process.env.RPC_URL ?? process.env.PONDER_RPC_URL_2 ?? ''),
  });
}

/** Verify an ETH tx was sent to treasury and meets minimum amount */
async function verifyTreasuryEthPayment(
  txHash: string,
  expectedWei?: string,
  chainId?: number,
  expectedSender?: string
): Promise<void> {
  if (!TREASURY_ADDRESS || TREASURY_ADDRESS === '0x') {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'TREASURY_ADDRESS is not configured',
    });
  }

  // Dedup against universe credit transactions
  const paymentRef = canonicalOnchainRef(txHash);
  const existing = await db
    .collection('universeCreditTransactions')
    .where('paymentRef', '==', paymentRef)
    .limit(1)
    .get();
  if (!existing.empty) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'This transaction has already been used to fund a universe pool',
    });
  }

  const client = getTreasuryChainClient(chainId);
  const tx = await client.getTransaction({ hash: paymentRef as Hash }).catch(() => {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message:
        'Transaction not found on-chain. Confirm it has been broadcast and included in a block.',
    });
  });

  const receipt = await client.getTransactionReceipt({ hash: paymentRef as Hash });
  if (receipt.status !== 'success') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Transaction was reverted on-chain.' });
  }

  // Reorg guard (audit M3) — fail closed before crediting.
  await assertEnoughConfirmations(client, receipt);

  if (tx.to?.toLowerCase() !== TREASURY_ADDRESS.toLowerCase()) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Transaction recipient does not match the platform treasury address.',
    });
  }

  // Verify the transaction was sent by the authenticated user
  if (!expectedSender) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Sender verification is required for treasury payment claims.',
    });
  }
  if (tx.from?.toLowerCase() !== expectedSender.toLowerCase()) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        'Transaction sender does not match your wallet address. You can only fund pools with your own payments.',
    });
  }

  if (expectedWei && expectedWei !== '0') {
    const minRequired = BigInt(expectedWei);
    if (tx.value < minRequired) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Insufficient ETH. Expected ~${expectedWei} wei, got ${tx.value.toString()} wei.`,
      });
    }
  }
}

/** Verify a $LOAR ERC20 transfer to treasury */
async function verifyTreasuryLoarPayment(
  txHash: string,
  expectedLoarWei: bigint,
  chainId?: number,
  expectedSender?: string
): Promise<void> {
  if (!LOAR_TOKEN_ADDRESS || LOAR_TOKEN_ADDRESS === '0x') {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'LOAR_TOKEN_ADDRESS is not configured',
    });
  }
  if (!TREASURY_ADDRESS || TREASURY_ADDRESS === '0x') {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'TREASURY_ADDRESS is not configured',
    });
  }

  const paymentRef = canonicalOnchainRef(txHash);
  const existing = await db
    .collection('universeCreditTransactions')
    .where('paymentRef', '==', paymentRef)
    .limit(1)
    .get();
  if (!existing.empty) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'This transaction has already been used to fund a universe pool',
    });
  }

  const client = getTreasuryChainClient(chainId);
  const receipt = await client.getTransactionReceipt({ hash: paymentRef as Hash }).catch(() => {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found on-chain.' });
  });

  if (receipt.status !== 'success') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Transaction was reverted on-chain.' });
  }

  // Reorg guard (audit M3) — fail closed before crediting.
  await assertEnoughConfirmations(client, receipt);

  const transferLog = receipt.logs.find(
    (log) =>
      log.address.toLowerCase() === LOAR_TOKEN_ADDRESS.toLowerCase() &&
      log.topics[0] === TRANSFER_TOPIC &&
      log.topics[2] &&
      `0x${log.topics[2].slice(26)}`.toLowerCase() === TREASURY_ADDRESS.toLowerCase()
  );

  if (!transferLog) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Transaction does not contain a $LOAR Transfer to the platform treasury.',
    });
  }

  // Verify the transfer was sent by the authenticated user
  if (!expectedSender) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Sender verification is required for treasury payment claims.',
    });
  }
  if (transferLog.topics[1]) {
    const sender = `0x${transferLog.topics[1].slice(26)}`.toLowerCase();
    if (sender !== expectedSender.toLowerCase()) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          'Token transfer sender does not match your wallet address. You can only fund pools with your own payments.',
      });
    }
  }

  const transferredWei = BigInt(transferLog.data);
  const minRequired = expectedLoarWei;
  if (transferredWei < minRequired) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Insufficient $LOAR transferred. Expected ~${expectedLoarWei.toString()} wei, got ${transferredWei.toString()} wei.`,
    });
  }
}

const universeCreditCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  return db.collection('universeCredits');
};
const universeCreditTxCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase is not configured' });
  return db.collection('universeCreditTransactions');
};

/** Read or initialise the universe credit pool document */
async function getPoolData(universeId: string) {
  const doc = await universeCreditCol().doc(universeId.toLowerCase()).get();
  if (!doc.exists) {
    return { balance: 0, totalPurchased: 0, totalSpent: 0 };
  }
  const d = doc.data()!;
  return {
    balance: (d.balance as number) || 0,
    totalPurchased: (d.totalPurchased as number) || 0,
    totalSpent: (d.totalSpent as number) || 0,
  };
}

// ── Router ────────────────────────────────────────────────────────────────

/**
 * Credits come from plans and credit packs, and belong to the person who paid.
 * Universes hold none, so pools take no new money and pay nothing out.
 */
function assertPoolsOpen(): void {
  if ((process.env.UNIVERSE_POOLS_ENABLED ?? '').toLowerCase() === 'true') return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'Universes no longer have their own credits. Buy credits or a plan at /pricing.',
  });
}

export const universeTreasuryRouter = router({
  // ── Pool balance (public) ─────────────────────────────────────────

  getPoolBalance: publicProcedure
    .input(z.object({ universeId: z.string() }))
    .query(async ({ input }) => {
      return getPoolData(input.universeId);
    }),

  // ── Pool packages (live pricing from platformConfig) ──────────────

  getPoolPackages: publicProcedure.query(async () => {
    const packages = await buildPackagesFromConfig();
    return packages.filter((p) => p.active);
  }),

  // ── Fund pool from treasury (admin only) ──────────────────────────
  //
  // The admin submits proof of payment (txHash for on-chain, or a
  // payment ref for fiat). The server records the credits in the
  // universe's shared pool — not in any individual user balance.

  fundPool: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        packageId: z.string(),
        paymentMethod: z.enum(['card', 'eth', 'crypto', 'loar']),
        /** On-chain tx hash or Stripe payment intent ID */
        paymentRef: z.string(),
        /** $LOAR token amount in wei (only for paymentMethod=loar) */
        loarAmount: z.string().optional(),
        /** Chain ID for on-chain payment verification (eth/crypto/loar) */
        chainId: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // INF-5: fundPool moves real money into the universe credit pool.
      // Use the strict admin check so a Firestore-side creator tamper alone
      // does not unlock treasury funding.
      if (!(await isUniverseAdminStrict(input.universeId, ctx.user.uid, input.chainId))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can fund the universe credit pool',
        });
      }
      assertPoolsOpen();

      // Use live pricing so ETH amounts reflect current ETH/USD rate
      const livePackages = await buildPackagesFromConfig();
      const pkg = livePackages.find((p) => p.id === input.packageId);
      if (!pkg || !pkg.active)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Package not found or inactive' });

      // ── Verify payment before issuing any credits ──────────────────
      if (input.paymentMethod === 'eth' || input.paymentMethod === 'crypto') {
        if (!pkg.ethPriceWei || pkg.ethPriceWei === '0') {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'ETH pricing is not configured. Cannot verify payment amount.',
          });
        }
        await verifyTreasuryEthPayment(
          input.paymentRef,
          pkg.ethPriceWei,
          input.chainId,
          ctx.user.address
        );
        await claimTxHash({
          txHash: input.paymentRef,
          purpose: `treasury:fund:${input.universeId.toLowerCase()}`,
          callerUid: ctx.user.uid,
          chainId: input.chainId,
          replay: 'reject',
        });
      } else if (input.paymentMethod === 'loar') {
        if (!input.loarAmount)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'loarAmount is required for $LOAR payments',
          });
        const expectedWei = parseUnits(pkg.loarTokenAmount.toString(), 18);
        await verifyTreasuryLoarPayment(
          input.paymentRef,
          expectedWei,
          input.chainId,
          ctx.user.address
        );
        await claimTxHash({
          txHash: input.paymentRef,
          purpose: `treasury:fund:${input.universeId.toLowerCase()}`,
          callerUid: ctx.user.uid,
          chainId: input.chainId,
          replay: 'reject',
        });
      } else {
        // card: verify Stripe PaymentIntent
        const expectedCents = Math.round(pkg.fiatPriceUsd * 100);
        await verifyStripePayment(input.paymentRef, input.packageId, expectedCents, ctx.user.uid);
        // Dedup is enforced atomically inside the transaction below
      }

      const isLoar = input.paymentMethod === 'loar';
      const totalCredits = isLoar
        ? pkg.credits + pkg.bonusCredits + pkg.loarBonusCredits
        : pkg.credits + pkg.bonusCredits;

      const universeId = input.universeId.toLowerCase();

      // Atomic: dedup + pool credit + tx record
      const paymentRef = canonicalOnchainRef(input.paymentRef);
      const txDocId = `fund-${universeId}-${paymentRef}`;
      const isCard = input.paymentMethod === 'card';
      const cardClaim = {
        paymentIntentId: input.paymentRef,
        purpose: `treasury:fund:${universeId}`,
        callerUid: ctx.user.uid,
        replay: 'reject' as const,
      };
      const newBalance = await db.runTransaction(async (tx) => {
        const dedupRef = universeCreditTxCol().doc(txDocId);
        const poolRef = universeCreditCol().doc(universeId);
        const dedupDoc = await tx.get(dedupRef);
        if (isCard) {
          await readPaymentIntentClaim(tx, cardClaim);
        }
        const poolDoc = await tx.get(poolRef);
        if (dedupDoc.exists) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'This payment reference has already been used to fund a universe pool',
          });
        }

        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolPurchased = (poolDoc.data()?.totalPurchased as number) || 0;

        if (isCard) {
          writePaymentIntentClaim(tx, cardClaim);
        }

        tx.set(
          poolRef,
          {
            universeId,
            balance: poolBalance + totalCredits,
            totalPurchased: poolPurchased + totalCredits,
            lastFundedAt: new Date(),
            updatedAt: new Date(),
          },
          { merge: true }
        );

        tx.set(dedupRef, {
          id: txDocId,
          universeId,
          type: 'fund',
          fundedByUid: ctx.user.uid.toLowerCase(),
          packageId: input.packageId,
          packageName: pkg.name,
          paymentMethod: input.paymentMethod,
          paymentRef,
          loarAmount: input.loarAmount ?? null,
          credits: totalCredits,
          pricePaidUsd: isLoar ? pkg.loarPriceUsd : pkg.fiatPriceUsd,
          marginPercent: isLoar ? 25 : 35,
          createdAt: new Date(),
        });

        return poolBalance + totalCredits;
      });

      return {
        ok: true,
        creditsAdded: totalCredits,
        newBalance,
      };
    }),

  // ── Spend from universe pool (team members only) ──────────────────
  //
  // Called server-side by credits.spend when useUniversePool=true.
  // Exposed here so it can also be called directly by generation routes.

  spendFromPool: sessionProcedure
    .input(
      z.object({
        universeId: z.string().max(200),
        generationType: z.string().max(50),
        // SEC-2: no longer trusted as the authoritative cost — accepted for
        // backward compatibility but ignored. The amount actually debited is
        // always looked up server-side from GENERATION_COSTS, since this
        // endpoint has no reservation tying it to real generation work and a
        // trusted client value let any active team member drain the pool.
        cost: z.number().min(1).max(100_000),
        generationId: z.string().max(200).optional(),
        modelId: z.string().max(100).optional(),
        metadata: z
          .record(
            z
              .string()
              .min(1)
              .max(50)
              .regex(/^[a-zA-Z0-9_-]+$/),
            z.string().max(500)
          )
          .optional()
          .refine((val) => !val || Object.keys(val).length <= 20, 'Max 20 metadata fields'),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();
      const callerUid = ctx.user.uid.toLowerCase();
      // SEC-2: cost is always looked up server-side — `cost` is
      // intentionally ignored (see input schema comment above).
      const cost = GENERATION_COSTS[input.generationType] ?? 1;

      // Verify membership
      const membership = (await getMembership(universeId, callerUid)) as any;
      const isAdmin = await isUniverseAdmin(universeId, callerUid);
      if (!isAdmin && (!membership || membership.status !== 'active')) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'You are not an active team member of this universe',
        });
      }

      // Atomic: allowance check + pool deduction + tx record
      const remainingPoolBalance = await db.runTransaction(async (tx) => {
        const poolRef = universeCreditCol().doc(universeId);
        const poolDoc = await tx.get(poolRef);
        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

        if (poolBalance < cost) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Universe credit pool is too low. Need ${cost}, available ${poolBalance}. Ask the universe admin to top up the pool.`,
          });
        }

        // Enforce monthly allowance and track spending for non-admins (inside transaction).
        // Always track spend even when monthlyAllowance is 0 (unlimited) for audit purposes.
        if (!isAdmin) {
          const memberDocId = `${universeId}-${callerUid}`;
          const memberRef = db.collection('universeTeamMembers').doc(memberDocId);
          const memberSnap = await tx.get(memberRef);
          const memberData = memberSnap.data()!;
          const periodStart = memberData.allowancePeriodStart?.toDate?.() ?? new Date(0);
          const now = new Date();
          const sameMonth =
            periodStart.getFullYear() === now.getFullYear() &&
            periodStart.getMonth() === now.getMonth();
          const usedThisMonth = sameMonth ? memberData.creditsUsedThisMonth || 0 : 0;

          // Enforce cap only when a non-zero allowance is set (0 = unlimited)
          if (
            memberData.monthlyAllowance > 0 &&
            usedThisMonth + cost > memberData.monthlyAllowance
          ) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Monthly credit allowance exceeded. Allowance: ${memberData.monthlyAllowance}, used: ${usedThisMonth}, requested: ${cost}`,
            });
          }

          // Always update spend tracking for audit trail
          tx.update(memberRef, {
            creditsUsedThisMonth: usedThisMonth + cost,
            allowancePeriodStart: sameMonth ? memberData.allowancePeriodStart : now,
            updatedAt: now,
          });
        }

        tx.set(
          poolRef,
          {
            balance: poolBalance - cost,
            totalSpent: poolSpent + cost,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        const spendRef = universeCreditTxCol().doc();
        tx.set(spendRef, {
          id: randomUUID(),
          universeId,
          type: 'spend',
          spentByUid: callerUid,
          generationType: input.generationType,
          credits: -cost,
          generationId: input.generationId ?? null,
          modelId: input.modelId ?? null,
          metadata: input.metadata ?? null,
          createdAt: new Date(),
        });

        return poolBalance - cost;
      });

      return {
        ok: true,
        creditsSpent: cost,
        remainingPoolBalance,
      };
    }),

  // ── Allocate credits from pool directly to a member's personal balance ──
  //
  // Alternative to pool-spending: admin can "pay out" credits to individual
  // team member accounts so they show up in the member's personal credit balance.

  allocateToMember: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        memberUid: z.string(),
        credits: z.number().min(1),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();
      // INF-5: allocation grants real credit-spend power to a member, so
      // require the strict on-chain owner check alongside the baseline.
      if (!(await isUniverseAdminStrict(universeId, ctx.user.uid))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can allocate credits to members',
        });
      }
      assertPoolsOpen();

      const memberUid = input.memberUid.toLowerCase();

      // Atomic: pool deduction + member credit + audit records
      const newPoolBalance = await db.runTransaction(async (tx) => {
        const poolRef = universeCreditCol().doc(universeId);
        const poolDoc = await tx.get(poolRef);
        const poolBalance = (poolDoc.data()?.balance as number) || 0;
        const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

        if (poolBalance < input.credits) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Universe credit pool has insufficient balance. Available: ${poolBalance}, requested: ${input.credits}`,
          });
        }

        const memberRef = db.collection('userCredits').doc(memberUid);
        const memberDoc = await tx.get(memberRef);
        const prev = memberDoc.data() ?? {};

        // Deduct from pool
        tx.set(
          poolRef,
          {
            balance: poolBalance - input.credits,
            totalSpent: poolSpent + input.credits,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        // Credit the member's personal balance
        tx.set(
          memberRef,
          {
            uid: memberUid,
            balance: (prev.balance || 0) + input.credits,
            totalBonusReceived: (prev.totalBonusReceived || 0) + input.credits,
            totalPurchased: prev.totalPurchased || 0,
            totalSpent: prev.totalSpent || 0,
            totalLoarPurchases: prev.totalLoarPurchases || 0,
            totalFiatPurchases: prev.totalFiatPurchases || 0,
            updatedAt: new Date(),
            ...(!memberDoc.exists && { createdAt: new Date() }),
          },
          { merge: true }
        );

        // Audit log on the universe side
        const auditRef = universeCreditTxCol().doc();
        tx.set(auditRef, {
          id: randomUUID(),
          universeId,
          type: 'allocate',
          allocatedByUid: ctx.user.uid.toLowerCase(),
          allocatedToUid: memberUid,
          credits: -input.credits,
          reason: input.reason ?? null,
          createdAt: new Date(),
        });

        // Personal credit transaction for the member
        const personalTxRef = db.collection('creditTransactions').doc();
        tx.set(personalTxRef, {
          uid: memberUid,
          type: 'grant',
          source: 'universe_treasury',
          credits: input.credits,
          reason: input.reason ?? `Universe treasury allocation from ${universeId}`,
          universeId,
          allocatedByUid: ctx.user.uid.toLowerCase(),
          createdAt: new Date(),
        });

        return poolBalance - input.credits;
      });

      return {
        ok: true,
        creditsAllocated: input.credits,
        newPoolBalance,
      };
    }),

  // ── Deposit on-chain revenue into credits ────────────────────────
  //
  // Bridge: creator claims ETH from PaymentRouter → converts to credits.
  // This is how NFT sales, marketplace fees, and subscriptions flow
  // from on-chain revenue into the universe's AI generation budget.
  //
  // Also triggers reward distribution to universe stakers.

  depositRevenue: sessionProcedure
    .input(
      z.object({
        universeId: z.string(),
        amountEth: z.string(), // ETH amount deposited (as string for precision)
        txHash: z.string(), // PaymentRouter claim tx or direct deposit tx
        source: z.enum([
          'nft_sales',
          'marketplace',
          'subscriptions',
          'licensing',
          'merch',
          'ads',
          'collabs',
          'canon_royalties',
          'remix_fees',
          'other',
        ]),
        /** What % goes to credits vs staker rewards. Default 70% credits, 30% stakers */
        creditSharePct: z.number().min(0).max(100).default(70),
        /** Chain ID for on-chain deposit verification */
        chainId: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();
      // INF-5: depositRevenue mints credits into the pool off of an on-chain
      // ETH claim, so the admin gate MUST reflect current chain state.
      if (!(await isUniverseAdminStrict(universeId, ctx.user.uid, input.chainId))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the universe admin can deposit revenue',
        });
      }
      assertPoolsOpen();

      // PAY-03: ETH→credits conversion mints real platform value at a fixed
      // CREDITS_PER_ETH rate. Sepolia ETH is free from faucets, so allowing this
      // on testnet lets any universe admin mint unlimited credits. Gate the
      // value→credits conversion to Ethereum mainnet (chainId 1) only.
      if (input.chainId !== 1) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Revenue deposits (ETH → credits) are only accepted on Ethereum mainnet.',
        });
      }

      // Dedup check
      const depositHash = canonicalOnchainRef(input.txHash);
      const existing = await universeCreditTxCol()
        .where('txHash', '==', depositHash)
        .limit(1)
        .get();
      if (!existing.empty) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'This transaction has already been deposited',
        });
      }

      const amountEth = parseFloat(input.amountEth);
      if (isNaN(amountEth) || amountEth <= 0)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid amount' });

      // Verify the deposit tx on-chain before issuing credits
      if (!TREASURY_ADDRESS || TREASURY_ADDRESS === '0x') {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'TREASURY_ADDRESS is not configured',
        });
      }
      const client = getTreasuryChainClient(input.chainId);
      const tx = await client.getTransaction({ hash: depositHash as Hash }).catch(() => {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message:
            'Deposit transaction not found on-chain. Confirm it has been broadcast and included in a block.',
        });
      });
      const receipt = await client.getTransactionReceipt({ hash: depositHash as Hash });
      if (receipt.status !== 'success') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Deposit transaction was reverted on-chain.',
        });
      }
      // Reorg guard (audit M3) — fail closed before minting credits.
      await assertEnoughConfirmations(client, receipt);
      if (tx.to?.toLowerCase() !== TREASURY_ADDRESS.toLowerCase()) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Deposit transaction recipient does not match the platform treasury address.',
        });
      }
      // Verify the deposit was sent by the authenticated user
      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Wallet address required on session. Please re-authenticate.',
        });
      }
      if (tx.from?.toLowerCase() !== ctx.user.address.toLowerCase()) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message:
            'Deposit transaction sender does not match your wallet address. You can only deposit your own transactions.',
        });
      }
      // Verify the deposited amount matches the claimed amount (0.1% tolerance for gas rounding)
      const claimedWei = parseUnits(input.amountEth, 18);
      const minRequired = (claimedWei * 999n) / 1000n;
      if (tx.value < minRequired) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Deposited ETH (${tx.value.toString()} wei) is less than the claimed amount (${claimedWei.toString()} wei).`,
        });
      }

      // Cross-flow dedup (PAY-01): burn this txHash so the same deposit can't
      // also be cashed in via credits/entitlements/fundPool.
      await claimTxHash({
        txHash: depositHash,
        purpose: `treasury:deposit:${universeId}`,
        callerUid: ctx.user.uid,
        chainId: input.chainId,
        replay: 'reject',
      });

      // Convert ETH to credits using a rate
      // Base: 1 ETH ≈ 100,000 credits at current pricing ($0.008/credit, ~$3200/ETH)
      const CREDITS_PER_ETH = 100_000;
      const totalCredits = Math.floor(amountEth * CREDITS_PER_ETH);

      // Split: credits for universe pool vs staker rewards
      const creditsPortion = Math.floor(totalCredits * (input.creditSharePct / 100));
      const stakerPortion = totalCredits - creditsPortion;

      // Atomic: dedup + pool credit + tx record
      const depositTxDocId = `deposit-${universeId}-${depositHash}`;
      await db.runTransaction(async (txn) => {
        const dedupRef = universeCreditTxCol().doc(depositTxDocId);
        const dedupDoc = await txn.get(dedupRef);
        if (dedupDoc.exists) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'This deposit has already been recorded',
          });
        }

        if (creditsPortion > 0) {
          const poolRef = universeCreditCol().doc(universeId);
          const poolDoc = await txn.get(poolRef);
          const poolBalance = (poolDoc.data()?.balance as number) || 0;
          const poolPurchased = (poolDoc.data()?.totalPurchased as number) || 0;

          txn.set(
            poolRef,
            {
              universeId,
              balance: poolBalance + creditsPortion,
              totalPurchased: poolPurchased + creditsPortion,
              lastFundedAt: new Date(),
              updatedAt: new Date(),
            },
            { merge: true }
          );
        }

        txn.set(dedupRef, {
          id: randomUUID(),
          universeId,
          type: 'revenue_deposit',
          depositedByUid: ctx.user.uid.toLowerCase(),
          txHash: depositHash,
          source: input.source,
          amountEth: input.amountEth,
          totalCredits,
          creditsPortion,
          stakerPortion,
          creditSharePct: input.creditSharePct,
          createdAt: new Date(),
        });
      });

      return {
        ok: true,
        totalCredits,
        creditsPortion,
        stakerPortion,
        source: input.source,
        note:
          stakerPortion > 0
            ? `${stakerPortion} credits worth of $LOAR rewards pending for universe stakers`
            : undefined,
      };
    }),

  // ── Transaction history for the universe pool ────────────────────

  getPoolHistory: protectedProcedure
    .use(requirePermission('universes.read'))
    .input(
      z.object({
        universeId: z.string(),
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ input, ctx }) => {
      const universeId = input.universeId.toLowerCase();

      // Must be admin or active team member
      const callerUid = ctx.user.uid.toLowerCase();
      const callerIsAdmin = await isUniverseAdmin(universeId, callerUid);
      const membership = (await getMembership(universeId, callerUid)) as any;

      if (!callerIsAdmin && (!membership || membership.status !== 'active')) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only universe admins and team members can view pool history',
        });
      }

      const snapshot = await universeCreditTxCol()
        .where('universeId', '==', universeId)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),
});
