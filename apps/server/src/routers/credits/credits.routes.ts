/**
 * Credits Router — generation credit system
 *
 * Pricing (services/credits/pricing.ts): one credit sells for $0.01 in every
 * package; LOAR's 35% take is built into each model's credit price. The $LOAR
 * token discount path is disabled for the alpha launch (purchaseWithLoar
 * returns a disabled error; package pricing reports fiat-equivalent fields).
 *
 * Credits are the internal unit consumed by all generation actions.
 * Users buy credit packages, then spend credits on generations.
 */
import type { Transaction } from 'firebase-admin/firestore';
import { packagePriceUsd } from '../../services/credits/pricing';
import {
  addPaidPatch,
  debitPatch,
  holdPatch,
  isHeld,
  paidBalanceOf,
} from '../../services/credits/funds';
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  requirePermission,
  router,
  sessionProcedure,
} from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { FIAT_MARGIN, LOAR_MARGIN, LOAR_TO_USD } from '../../services/video-models';
import { getPlatformConfig, getPublicFeatureFlags } from '../../services/platformConfig';
import { assertFeatureEnabledOrForbidden } from '../../lib/feature-guards';
import { verifyStripePayment } from './stripe.routes';
import { claimTxHash } from '../../services/tx-verify';
import { readPaymentIntentClaim, writePaymentIntentClaim } from '../../lib/stripe-payment-claim';
import { canonicalOnchainRef, resolvePaymentChainId } from '../../lib/payment-chains';
import { reconcileSingleOrder, reconcileOrders } from '../../services/order-reconciliation';
import { createPublicClient, http, parseUnits, type Hash } from 'viem';
import { sepolia, mainnet } from 'viem/chains';

// ── Chain clients for on-chain tx verification ───────────────────────
//
// SRV-5: require a non-empty URL per chain. An empty string is accepted by
// viem's `http()` silently and falls back to the chain's default RPC (public
// Infura endpoints with aggressive rate limits), which can make verification
// either silently fail or cross-contaminate chain state under load. In
// production we refuse to boot with empty URLs; in dev we log loudly.
function requireRpc(name: string, ...candidates: (string | undefined)[]): string {
  const url = candidates.map((c) => (c ?? '').trim()).find((c) => c.length > 0);
  if (!url) {
    const msg = `[credits] ${name} is required for on-chain payment verification`;
    if (process.env.NODE_ENV === 'production') {
      throw new Error(msg);
    }
    console.warn(`${msg} (using viem default for dev only — DO NOT deploy like this)`);
    return '';
  }
  return url;
}

const sepoliaClient = createPublicClient({
  chain: sepolia,
  transport: http(requireRpc('RPC_URL', process.env.RPC_URL, process.env.PONDER_RPC_URL_2)),
});

const mainnetClient = createPublicClient({
  chain: mainnet,
  transport: http(requireRpc('RPC_URL_MAINNET', process.env.RPC_URL_MAINNET)),
});

/** Maximum age of a payment tx that can still be redeemed for credits (amplifies PAY-01). */
const MAX_TX_AGE_SECONDS = 24 * 60 * 60; // 24 hours

/**
 * Minimum block confirmations before an ETH payment can be redeemed for credits.
 * Closes the reorg gap (audit M3/M4): a 0–1 conf receipt can be reorged out and
 * the funds returned to the payer, so we wait ~6 blocks (mirrors entitlements).
 */
const MIN_CONFIRMATIONS = 6n;

// ── RPC response cache (prevents DoS via repeated verification calls) ───
const TX_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const TX_CACHE_MAX = 500;
const txCache = new Map<string, { data: any; ts: number }>();

function getCachedOrFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const cached = txCache.get(key);
  if (cached && Date.now() - cached.ts < TX_CACHE_TTL) return cached.data as Promise<T>;
  const promise = fetcher();
  promise
    .then((data) => {
      if (txCache.size >= TX_CACHE_MAX) {
        // Evict oldest entry
        const oldest = txCache.keys().next().value;
        if (oldest) txCache.delete(oldest);
      }
      txCache.set(key, { data, ts: Date.now() });
    })
    .catch((err) => {
      console.error(`[txCache] Fetch failed for ${key}:`, err?.message || err);
    });
  return promise;
}

/** Get the appropriate chain client based on chain ID. */
function getChainClient(chainId?: number) {
  const id = resolvePaymentChainId(chainId);
  if (id === mainnet.id) return mainnetClient;
  if (id === sepolia.id) return sepoliaClient;
  throw new Error(`No payment RPC client for chain ${id}.`);
}

/** Chain name for error messages. */
function getChainName(chainId?: number) {
  if (chainId === mainnet.id) return 'Ethereum';
  return 'Sepolia';
}

const TREASURY_ADDRESS = (process.env.TREASURY_ADDRESS ?? '') as `0x${string}`;

/**
 * Verify an ETH or native-crypto payment by checking that the tx:
 * 1. Has not already been used (deduplication against creditTransactions)
 * 2. Exists on-chain and was not reverted
 * 3. Was sent to TREASURY_ADDRESS
 * 4. Transferred at least the expected amount (when expectedWei is set and non-zero)
 */
async function verifyEthPayment(
  paymentRef: string,
  chainId?: number,
  expectedWei?: string,
  expectedSender?: string
): Promise<void> {
  if (!TREASURY_ADDRESS || TREASURY_ADDRESS === '0x') {
    throw new Error('TREASURY_ADDRESS is not configured on the server');
  }

  // Note: dedup is enforced atomically inside the Firestore transaction
  // (purchaseWithFiat / purchaseWithLoar). No pre-check here to avoid
  // a TOCTOU race where two concurrent requests both pass the query
  // but the transaction correctly rejects the second one.

  const client = getChainClient(chainId);
  const resolvedChainId = resolvePaymentChainId(chainId);
  const chainName = getChainName(resolvedChainId);
  const hash = canonicalOnchainRef(paymentRef);

  // Cache keys use the chain the receipt is read from, and a lowercased hash.
  // A raw caller chainId of `undefined` is mainnet in production; keying the
  // cache as Sepolia would reuse a testnet payload for that mainnet read.
  const cacheChain = String(resolvedChainId);
  let tx: any;
  try {
    tx = await getCachedOrFetch(
      `tx-${cacheChain}-${hash}`,
      () => client.getTransaction({ hash: hash as Hash }) as any
    );
  } catch {
    throw new Error(
      `Transaction not found on ${chainName}. Confirm it has been broadcast and included in a block.`
    );
  }

  const receipt = await getCachedOrFetch(`receipt-${cacheChain}-${hash}`, () =>
    client.getTransactionReceipt({ hash: hash as Hash })
  );
  if (receipt.status !== 'success') {
    throw new Error('Transaction was reverted on-chain. No credits will be issued.');
  }

  if (tx.to?.toLowerCase() !== TREASURY_ADDRESS.toLowerCase()) {
    throw new Error(
      'Transaction recipient does not match the platform treasury address. Ensure you sent funds to the correct address.'
    );
  }

  // C4 fix: Verify the transaction was sent by the authenticated user
  if (!expectedSender) {
    throw new Error('Sender verification is required for payment claims.');
  }
  if (tx.from?.toLowerCase() !== expectedSender.toLowerCase()) {
    throw new Error(
      'Transaction sender does not match your wallet address. You can only claim credits for your own payments.'
    );
  }

  // Confirmation guard (audit M3/M4): refuse to credit a tx that has not yet
  // accumulated enough confirmations — a fresh receipt can be reorged out and
  // the ETH returned to the payer. This is a HARD, fail-closed check: if the
  // latest-block lookup fails we throw rather than silently crediting.
  let latestBlock: bigint;
  try {
    latestBlock = await getCachedOrFetch(`latestblock-${cacheChain}`, () =>
      client.getBlockNumber()
    );
  } catch {
    throw new Error(
      'Could not confirm payment finality (RPC error reading latest block). Please retry shortly.'
    );
  }
  const confirmations = latestBlock - receipt.blockNumber;
  if (confirmations < MIN_CONFIRMATIONS) {
    throw new Error(
      `Transaction has only ${confirmations} confirmation(s); need ≥ ${MIN_CONFIRMATIONS}. Retry shortly.`
    );
  }

  // Amplifies PAY-01: reject txs older than MAX_TX_AGE_SECONDS. Combined with dedup
  // this shrinks the window in which a leaked tx hash is replayable. This age check
  // stays best-effort — an RPC hiccup here falls through (dedup + confirmations
  // above still protect us); only confirmations are fail-closed.
  try {
    const block = await getCachedOrFetch(
      `block-${cacheChain}-${receipt.blockNumber.toString()}`,
      () => client.getBlock({ blockNumber: receipt.blockNumber })
    );
    const ageSeconds = Math.floor(Date.now() / 1000) - Number(block.timestamp);
    if (ageSeconds > MAX_TX_AGE_SECONDS) {
      throw new Error(
        `Transaction is too old (${ageSeconds}s). Payments must be claimed within ${MAX_TX_AGE_SECONDS / 3600}h of confirmation.`
      );
    }
  } catch (err: any) {
    if (err?.message?.startsWith('Transaction is too old')) throw err;
    // If we cannot resolve the block (RPC error), fall through — dedup still protects us.
  }

  // Enforce minimum payment amount when a price is configured
  if (expectedWei && expectedWei !== '0') {
    const expected = BigInt(expectedWei);
    const minRequired = expected;
    if (tx.value < minRequired) {
      throw new Error(
        `Insufficient ETH transferred. Expected ~${expectedWei} wei, got ${tx.value.toString()} wei.`
      );
    }
  }
}

const creditsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('userCredits');
};
const creditTxCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('creditTransactions');
};
const creditPackagesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('creditPackages');
};

// ── Payment Methods ───────────────────────────────────────────────────

type PaymentMethod = 'card' | 'eth' | 'crypto' | 'loar';

function getMarginForMethod(method: PaymentMethod): number {
  return method === 'loar' ? LOAR_MARGIN : FIAT_MARGIN;
}

function getMarginLabel(method: PaymentMethod): string {
  void method;
  return '35%';
}

// ── Credit Packages (hardcoded defaults, overridable via Firestore) ───

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  /** USD price: credits × $0.01 (card/ETH/crypto) */
  fiatPriceUsd: number;
  /** USD price paid in $LOAR (same as fiat during alpha) */
  loarPriceUsd: number;
  /** $LOAR token amount needed */
  loarTokenAmount: number;
  /** ETH price in wei (approximate, updated by admin) */
  ethPriceWei: string;
  popular: boolean;
  active: boolean;
  /** Extra bonus credits for $LOAR purchases (10% of base) */
  loarBonusCredits: number;
}

/** Base cost per credit in USD (what we pay providers on average) */
const BASE_CREDIT_COST_USD = 0.008;

// Static package *definitions* — credits and bonuses never change.
// Prices (fiatPriceUsd, loarPriceUsd, etc.) are computed dynamically
// from platformConfig so the admin can adjust margins without redeployment.
// One credit = $0.01 in every package (services/credits/pricing.ts). LOAR's 35%
// is already in each model's credit price, so packages add no margin and carry
// no bonus credits: a bonus is a discount that would eat into the 35%.
const PACKAGE_DEFINITIONS = [
  // 400, not 100: a $1 card charge lost about 30% to the fixed card fee.
  { id: 'starter', name: 'Starter', credits: 400, bonusCredits: 0, popular: false },
  { id: 'creator', name: 'Creator', credits: 500, bonusCredits: 0, popular: true },
  { id: 'pro', name: 'Pro', credits: 1500, bonusCredits: 0, popular: false },
  { id: 'studio', name: 'Studio', credits: 5000, bonusCredits: 0, popular: false },
  { id: 'enterprise', name: 'Enterprise', credits: 20000, bonusCredits: 0, popular: false },
] as const;

function buildPackage(
  id: string,
  name: string,
  credits: number,
  bonusCredits: number,
  popular: boolean,
  fiatMargin = FIAT_MARGIN,
  _loarMargin = LOAR_MARGIN,
  _loarBonusFraction = 0.1,
  baseCreditCostUsd = BASE_CREDIT_COST_USD,
  ethPriceUsd = 3000
): CreditPackage {
  // Margin and base cost are deliberately unused: the 35% is in model prices.
  void fiatMargin;
  void baseCreditCostUsd;
  const fiatPriceUsd = packagePriceUsd(credits);
  // Alpha launch: no LOAR discount — LOAR fields mirror fiat pricing with no bonus
  const loarPriceUsd = fiatPriceUsd;
  const loarTokenAmount = Math.ceil(loarPriceUsd / LOAR_TO_USD);
  const loarBonusCredits = 0;

  // Compute expected ETH wei from the fiat price and ETH/USD rate
  const ethPriceWei =
    ethPriceUsd > 0 ? parseUnits((fiatPriceUsd / ethPriceUsd).toFixed(18), 18).toString() : '0';

  return {
    id,
    name,
    credits,
    bonusCredits,
    fiatPriceUsd,
    loarPriceUsd,
    loarTokenAmount,
    ethPriceWei,
    popular,
    active: true,
    loarBonusCredits,
  };
}

/** Static defaults — used by other routers (e.g. universeTreasury) that don't need live pricing */
export const DEFAULT_PACKAGES: CreditPackage[] = PACKAGE_DEFINITIONS.map((p) =>
  buildPackage(p.id, p.name, p.credits, p.bonusCredits, p.popular)
);

/** Build packages with live margins from platformConfig */
export async function buildPackagesFromConfig(): Promise<CreditPackage[]> {
  const cfg = await getPlatformConfig();
  return PACKAGE_DEFINITIONS.map((p) =>
    buildPackage(
      p.id,
      p.name,
      p.credits,
      p.bonusCredits,
      p.popular,
      cfg.fiatMargin,
      cfg.loarMargin,
      cfg.loarCreditBonusFraction,
      cfg.baseCreditCostUsd,
      cfg.ethPriceUsd
    )
  );
}

// ── Generation Costs (credits per action) ─────────────────────────────

export const GENERATION_COSTS: Record<string, number> = {
  image: 3,
  video_draft: 5,
  video_standard: 13,
  video_premium: 35,
  story: 5,
  spinoff: 20,
  character: 8,
  scene: 15,
  voiceover: 10,
  caption: 2,
  // Legacy mappings
  video: 13,
};

// ── Grant helpers ─────────────────────────────────────────────────────

export type GrantSource = 'admin' | 'quest' | 'affiliate' | 'promo' | 'signup';

/**
 * Add credits to a user inside an existing Firestore transaction.
 * The caller is responsible for ensuring the transaction's read phase
 * has already happened before any writes (Firestore requires all reads
 * before writes).
 */
export async function grantCreditsInTxn(
  tx: Transaction,
  uid: string,
  credits: number,
  source: GrantSource,
  reason: string
): Promise<void> {
  const userRef = creditsCol().doc(uid);
  const userDoc = await tx.get(userRef);
  const now = new Date();

  if (userDoc.exists) {
    const data = userDoc.data()!;
    tx.update(userRef, {
      balance: (data.balance || 0) + credits,
      totalBonusReceived: (data.totalBonusReceived || 0) + credits,
      updatedAt: now,
    });
  } else {
    tx.set(userRef, {
      uid,
      balance: credits,
      totalPurchased: 0,
      totalSpent: 0,
      totalBonusReceived: credits,
      totalLoarPurchases: 0,
      totalFiatPurchases: 0,
      createdAt: now,
      updatedAt: now,
    });
  }

  const txRef = creditTxCol().doc();
  tx.set(txRef, {
    uid,
    type: 'grant',
    source,
    credits,
    reason,
    createdAt: now,
  });
}

// ── Router ────────────────────────────────────────────────────────────

export const creditsRouter = router({
  // ── Balance ─────────────────────────────────────────────────────

  getBalance: protectedProcedure.use(requirePermission('credits.read')).query(async ({ ctx }) => {
    const doc = await creditsCol().doc(ctx.user.uid).get();
    if (!doc.exists) {
      return {
        balance: 0,
        paidBalance: 0,
        onHold: false,
        totalPurchased: 0,
        totalSpent: 0,
        totalBonusReceived: 0,
        totalLoarPurchases: 0,
        totalFiatPurchases: 0,
      };
    }
    const data = doc.data()!;
    return {
      balance: data.balance || 0,
      /** The part of the balance that was bought. */
      paidBalance: paidBalanceOf(data),
      onHold: isHeld(data),
      totalPurchased: data.totalPurchased || 0,
      totalSpent: data.totalSpent || 0,
      totalBonusReceived: data.totalBonusReceived || 0,
      totalLoarPurchases: data.totalLoarPurchases || 0,
      totalFiatPurchases: data.totalFiatPurchases || 0,
    };
  }),

  // ── Packages ────────────────────────────────────────────────────

  getPackages: publicProcedure.query(async () => {
    // Admin-configured overrides in Firestore take priority
    try {
      const snapshot = await creditPackagesCol().where('active', '==', true).get();

      if (snapshot.docs.length > 0) {
        return (
          snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as CreditPackage[]
        ).sort((a, b) => (a.credits ?? 0) - (b.credits ?? 0));
      }
    } catch {
      // fall through to dynamic defaults
    }

    // Build with live margins from platformConfig
    return (await buildPackagesFromConfig()).filter((p) => p.active);
  }),

  // ── Purchase with Fiat / ETH / Crypto ($0.01 a credit) ─────────

  purchaseWithFiat: sessionProcedure
    .input(
      z
        .object({
          packageId: z.string(),
          paymentMethod: z.enum(['card', 'eth', 'crypto']),
          /** For card: Stripe payment intent ID. For ETH/crypto: tx hash */
          paymentRef: z.string(),
          amountPaid: z.string().optional(), // wei for ETH, USD cents for card
          /** Chain ID for on-chain payment verification (required for eth/crypto) */
          chainId: z.number().optional(),
        })
        .refine((data) => data.paymentMethod === 'card' || data.chainId !== undefined, {
          message: 'chainId is required for ETH/crypto payments',
          path: ['chainId'],
        })
    )
    .mutation(async ({ input, ctx }) => {
      await assertFeatureEnabledOrForbidden('purchase');

      // Use live pricing so ETH amounts reflect current ETH/USD rate
      const livePackages = await buildPackagesFromConfig();
      const pkg = livePackages.find((p) => p.id === input.packageId);
      if (!pkg || !pkg.active) throw new Error('Package not found or inactive');

      if (input.paymentMethod === 'eth' || input.paymentMethod === 'crypto') {
        // Verify on-chain: tx exists, confirmed, sent to treasury, correct amount
        if (!pkg.ethPriceWei || pkg.ethPriceWei === '0') {
          throw new Error('ETH pricing is not configured. Cannot verify payment amount.');
        }
        await verifyEthPayment(input.paymentRef, input.chainId, pkg.ethPriceWei, ctx.user.address);
        // Cross-flow dedup (PAY-01): burn this txHash in the shared ledger so the
        // same on-chain payment can't ALSO be redeemed via entitlements/treasury.
        // Idempotent for the same user+purpose, so legit re-submits still work.
        await claimTxHash({
          txHash: input.paymentRef,
          purpose: `credits:${input.packageId}`,
          callerUid: ctx.user.uid,
          chainId: input.chainId,
          replay: 'reject',
        });
      } else {
        // card: Verify Stripe PaymentIntent succeeded with correct package and amount
        const expectedCents = Math.round(pkg.fiatPriceUsd * 100);
        await verifyStripePayment(input.paymentRef, input.packageId, expectedCents, ctx.user.uid);
        // Dedup is enforced atomically inside the transaction below
      }

      const totalCredits = pkg.credits + pkg.bonusCredits;

      // Dedup key lowercases tx hashes. Firestore ids are case-sensitive, so
      // `0xAb` and `0xab` would otherwise be two credit grants for one payment.
      // Stripe intent ids are not hashes and are left unchanged.
      //
      // Idempotency: if the same authenticated user re-submits the same paymentRef
      // (Stripe Elements double-confirm on an already-succeeded intent, page refresh
      // after success, etc.) we return the originally-issued credits instead of
      // throwing. A different uid hitting the same ref still gets rejected.
      // On-chain methods claim the hash with replay: 'reject' before this, so a
      // second ETH submit fails closed instead of minting again.
      const txDocId = `fiat-${canonicalOnchainRef(input.paymentRef)}`;
      const isCard = input.paymentMethod === 'card';
      const cardClaim = {
        paymentIntentId: input.paymentRef,
        purpose: `credits:${input.packageId}`,
        callerUid: ctx.user.uid,
      };
      const txResult = await db.runTransaction(async (tx) => {
        const dedupRef = creditTxCol().doc(txDocId);
        const userRef = creditsCol().doc(ctx.user.uid);
        const dedupDoc = await tx.get(dedupRef);
        const claimState = isCard ? await readPaymentIntentClaim(tx, cardClaim) : 'fresh';
        const userDoc = await tx.get(userRef);
        if (dedupDoc.exists) {
          const existing = dedupDoc.data() ?? {};
          if (existing.uid !== ctx.user.uid) {
            throw new Error('This payment reference has already been used');
          }
          return {
            idempotent: true as const,
            totalCredits: (existing.totalCredits as number) ?? totalCredits,
            baseCredits: (existing.credits as number) ?? pkg.credits,
            bonusCredits: (existing.bonusCredits as number) ?? pkg.bonusCredits,
            pricePaid: (existing.pricePaidUsd as number) ?? pkg.fiatPriceUsd,
          };
        }
        if (claimState === 'idempotent') {
          return {
            idempotent: true as const,
            totalCredits,
            baseCredits: pkg.credits,
            bonusCredits: pkg.bonusCredits,
            pricePaid: pkg.fiatPriceUsd,
          };
        }

        const prev = userDoc.data() ?? {};

        const updated: Record<string, any> = {
          uid: ctx.user.uid,
          ...addPaidPatch(prev, totalCredits),
          totalPurchased: (prev.totalPurchased || 0) + pkg.credits,
          totalBonusReceived: (prev.totalBonusReceived || 0) + pkg.bonusCredits,
          totalFiatPurchases: (prev.totalFiatPurchases || 0) + 1,
          totalSpent: prev.totalSpent || 0,
          totalLoarPurchases: prev.totalLoarPurchases || 0,
          updatedAt: new Date(),
          ...(!userDoc.exists && { createdAt: new Date() }),
        };

        if (isCard && claimState === 'fresh') {
          writePaymentIntentClaim(tx, cardClaim);
        }
        tx.set(userRef, updated, { merge: true });
        tx.set(dedupRef, {
          id: txDocId,
          uid: ctx.user.uid,
          type: 'purchase',
          paymentMethod: input.paymentMethod,
          packageId: input.packageId,
          packageName: pkg.name,
          credits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          totalCredits,
          pricePaidUsd: pkg.fiatPriceUsd,
          marginPercent: 35,
          paymentRef: canonicalOnchainRef(input.paymentRef),
          amountPaid: input.amountPaid || null,
          createdAt: new Date(),
        });

        return {
          idempotent: false as const,
          totalCredits,
          baseCredits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          pricePaid: pkg.fiatPriceUsd,
        };
      });

      if (!txResult.idempotent) {
        void import('../../lib/analytics').then(({ captureServerEvent }) =>
          captureServerEvent('credits:purchase_completed', {
            distinctId: ctx.user.uid,
            paymentMethod: input.paymentMethod,
            packageId: input.packageId,
            credits: txResult.totalCredits,
            pricePaidUsd: txResult.pricePaid,
          })
        );
      }

      return {
        ok: true,
        creditsAdded: txResult.totalCredits,
        baseCredits: txResult.baseCredits,
        bonusCredits: txResult.bonusCredits,
        pricePaid: txResult.pricePaid,
        paymentMethod: input.paymentMethod,
        margin: '35%',
        idempotent: txResult.idempotent,
      };
    }),

  // ── Purchase with $LOAR — DISABLED for alpha launch ────────────

  purchaseWithLoar: sessionProcedure
    .input(
      z.object({
        packageId: z.string(),
        txHash: z.string(),
        loarAmount: z.string(),
        chainId: z.number().optional(),
      })
    )
    .mutation(async () => {
      throw new Error(
        'Buying credits with $LOAR is not available during the alpha launch. Please use card or ETH.'
      );
    }),

  // ── Purchase with LOAR Balance (reward credits → package credits) ──

  purchaseWithBalance: sessionProcedure
    .input(
      z.object({
        packageId: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertFeatureEnabledOrForbidden('purchase');

      const livePackages = await buildPackagesFromConfig();
      const pkg = livePackages.find((p) => p.id === input.packageId);
      if (!pkg || !pkg.active) throw new Error('Package not found or inactive');

      const loarCost = pkg.loarTokenAmount; // platform LOAR to deduct

      // Atomic: check balance, deduct cost, add package credits
      const result = await db.runTransaction(async (tx) => {
        const userRef = creditsCol().doc(ctx.user.uid);
        const userDoc = await tx.get(userRef);
        const prev = userDoc.data() ?? {};
        const currentBalance = prev.balance || 0;

        if (currentBalance < loarCost) {
          throw new Error(
            `Insufficient LOAR balance. You have ${currentBalance} but need ${loarCost}.`
          );
        }

        // Balance payment gets base + package bonus (no extra LOAR bonus)
        const totalCredits = pkg.credits + pkg.bonusCredits;
        // Same ledger is debited and credited. A package that returns more
        // credits than it spends can be looped into an unbounded balance.
        if (totalCredits > loarCost) {
          throw new Error(
            'This package cannot be bought with balance: it would mint more credits than it spends.'
          );
        }
        const netChange = totalCredits - loarCost;

        tx.set(
          userRef,
          {
            uid: ctx.user.uid,
            // Never raises paidBalance or totalPurchased: no money came in.
            // Counting it as a purchase unlocked referral rewards for free.
            ...debitPatch(prev, -netChange),
            totalSpent: prev.totalSpent || 0,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        // Record the transaction
        const txDocId = `balance-${ctx.user.uid}-${Date.now()}`;
        tx.set(creditTxCol().doc(txDocId), {
          id: txDocId,
          uid: ctx.user.uid,
          type: 'purchase',
          paymentMethod: 'balance',
          packageId: input.packageId,
          packageName: pkg.name,
          credits: pkg.credits,
          bonusCredits: pkg.bonusCredits,
          totalCredits,
          loarDeducted: loarCost,
          createdAt: new Date(),
        });

        return { totalCredits, netChange };
      });

      return {
        ok: true,
        creditsAdded: result.totalCredits,
        baseCredits: pkg.credits,
        bonusCredits: pkg.bonusCredits,
        loarDeducted: loarCost,
        paymentMethod: 'balance' as const,
      };
    }),

  // ── Spend Credits ───────────────────────────────────────────────

  spend: protectedProcedure
    .use(requirePermission('credits.spend'))
    .input(
      z.object({
        generationType: z.string().max(50),
        // SEC-2: no longer trusted as the authoritative cost — see below.
        // Kept accepted-but-ignored so existing callers don't break; the
        // actual amount debited is always looked up server-side from
        // GENERATION_COSTS so a caller can't self-declare an inflated cost
        // (this endpoint has no reservation tying it to real generation work,
        // so trusting a client-supplied amount let any active universe team
        // member drain the shared pool).
        creditOverride: z.number().min(1).max(10_000).optional(),
        universeId: z.string().max(200).optional(),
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
        /**
         * When true and universeId is set, deduct from the universe's shared
         * credit pool (funded from the universe treasury) instead of the
         * caller's personal balance. The caller must be an active team member
         * or the universe admin.
         */
        useUniversePool: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // SEC-2: cost is always looked up server-side — `creditOverride` is
      // intentionally ignored (see input schema comment above).
      const cost = GENERATION_COSTS[input.generationType] ?? 1;

      // ── Universe pool path ────────────────────────────────────────
      if (input.useUniversePool && input.universeId) {
        const universeId = input.universeId.toLowerCase();
        const callerUid = ctx.user.uid.toLowerCase();

        // Use isUniverseAdmin which correctly handles Safe multi-sig universes
        const { isUniverseAdmin } = await import('../../lib/safe-admin');
        const isAdmin = await isUniverseAdmin(universeId, callerUid);

        // Atomic: membership + allowance check + pool deduction + tx record
        // Membership is verified INSIDE the transaction to prevent TOCTOU races
        // (e.g. member removed between check and spend).
        const remainingBalance = await db.runTransaction(async (tx) => {
          const poolRef = db.collection('universeCredits').doc(universeId);
          const poolDoc = await tx.get(poolRef);
          const poolBalance = (poolDoc.data()?.balance as number) || 0;
          const poolSpent = (poolDoc.data()?.totalSpent as number) || 0;

          // Points no longer gate generation (BYOK). The pool balance is
          // tracked for display only — never block a spend, never go negative.

          // Verify membership inside transaction — re-read to prevent TOCTOU
          const memberDocId = `${universeId}-${callerUid}`;
          const memberRef = db.collection('universeTeamMembers').doc(memberDocId);
          const memberSnap = await tx.get(memberRef);
          const memberData = memberSnap.exists ? memberSnap.data()! : null;
          const isMember = !!memberData && memberData.status === 'active';

          if (!isAdmin && !isMember) {
            throw new Error('You are not an active team member of this universe');
          }

          // Enforce monthly allowance and track spending for non-admins (inside transaction).
          // Always track spend even when monthlyAllowance is 0 (unlimited) for audit purposes.
          if (!isAdmin && memberData) {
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
              throw new Error(
                `Monthly credit allowance exceeded. Allowance: ${memberData.monthlyAllowance}, used: ${usedThisMonth}, need: ${cost}`
              );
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
              balance: Math.max(0, poolBalance - cost),
              totalSpent: poolSpent + cost,
              updatedAt: new Date(),
            },
            { merge: true }
          );

          const spendRef = db.collection('universeCreditTransactions').doc();
          tx.set(spendRef, {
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
          remainingBalance,
          source: 'universe_pool',
        };
      }

      // ── Personal balance path (default) ──────────────────────────
      const remainingBalance = await db.runTransaction(async (tx) => {
        const userRef = creditsCol().doc(ctx.user.uid);
        const userDoc = await tx.get(userRef);

        const data = (userDoc.data() ?? {}) as Record<string, number | undefined>;
        const balance = data.balance || 0;
        // Points no longer gate generation (BYOK) — record spend, clamp at 0.
        tx.set(
          userRef,
          {
            ...debitPatch(data, cost),
            totalSpent: (data.totalSpent || 0) + cost,
            updatedAt: new Date(),
          },
          { merge: true }
        );

        // Use a deterministic ID to prevent duplicate spend records
        const spendDocRef = creditTxCol().doc(
          `spend-${ctx.user.uid}-${Date.now()}-${randomUUID().slice(0, 8)}`
        );
        tx.set(spendDocRef, {
          uid: ctx.user.uid,
          type: 'spend',
          generationType: input.generationType,
          credits: -cost,
          universeId: input.universeId || null,
          generationId: input.generationId || null,
          modelId: input.modelId || null,
          metadata: input.metadata || null,
          createdAt: new Date(),
        });

        return balance - cost;
      });

      return {
        ok: true,
        creditsSpent: cost,
        remainingBalance,
        source: 'personal',
      };
    }),

  // ── Grant (platform/admin/quests) ───────────────────────────────

  grant: adminProcedure
    .input(
      z.object({
        targetUid: z.string(),
        credits: z.number().min(1),
        reason: z.string(),
        source: z.enum(['admin', 'quest', 'affiliate', 'promo']).default('admin'),
      })
    )
    .mutation(async ({ input }) => {
      await db.runTransaction((tx) =>
        grantCreditsInTxn(tx, input.targetUid, input.credits, input.source, input.reason)
      );
      return { ok: true };
    }),

  /** Freeze an account's credits, or release them after a payment problem is settled. */
  setHold: adminProcedure
    .input(z.object({ targetUid: z.string().min(1), hold: z.boolean() }))
    .mutation(async ({ input }) => {
      await creditsCol()
        .doc(input.targetUid)
        .set(
          input.hold
            ? holdPatch('admin')
            : {
                creditHold: false,
                creditHoldReason: null,
                creditDebt: 0,
                creditHoldReleasedAt: new Date(),
              },
          { merge: true }
        );
      return { ok: true };
    }),

  // ── History ─────────────────────────────────────────────────────

  getHistory: protectedProcedure
    .use(requirePermission('credits.read'))
    .input(z.object({ limit: z.number().min(1).max(100).default(20) }))
    .query(async ({ input, ctx }) => {
      const snapshot = await creditTxCol()
        .where('uid', '==', ctx.user.uid)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();

      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }),

  // ── Costs ───────────────────────────────────────────────────────

  getCosts: publicProcedure.query(() => GENERATION_COSTS),

  // ── Price Comparison ────────────────────────────────────────────

  comparePricing: publicProcedure
    .input(z.object({ packageId: z.string() }))
    .query(async ({ input }) => {
      const packages = await buildPackagesFromConfig();
      const pkg = packages.find((p) => p.id === input.packageId);
      if (!pkg) return null;

      const cfg = await getPlatformConfig();
      const fiatMarginPct = Math.round((cfg.fiatMargin - 1) * 100);
      const loarMarginPct = Math.round((cfg.loarMargin - 1) * 100);

      return {
        packageName: pkg.name,
        baseCredits: pkg.credits,
        fiat: {
          priceUsd: pkg.fiatPriceUsd,
          bonusCredits: pkg.bonusCredits,
          totalCredits: pkg.credits + pkg.bonusCredits,
          margin: `${fiatMarginPct}%`,
          perCreditUsd:
            Math.round((pkg.fiatPriceUsd / (pkg.credits + pkg.bonusCredits)) * 1000) / 1000,
        },
        loar: {
          priceUsd: pkg.loarPriceUsd,
          loarTokens: pkg.loarTokenAmount,
          bonusCredits: pkg.bonusCredits + pkg.loarBonusCredits,
          totalCredits: pkg.credits + pkg.bonusCredits + pkg.loarBonusCredits,
          margin: `${loarMarginPct}%`,
          perCreditUsd:
            Math.round(
              (pkg.loarPriceUsd / (pkg.credits + pkg.bonusCredits + pkg.loarBonusCredits)) * 1000
            ) / 1000,
          savingsUsd: Math.round((pkg.fiatPriceUsd - pkg.loarPriceUsd) * 100) / 100,
          extraCredits: pkg.loarBonusCredits,
        },
      };
    }),

  // ── Feature kill switches (public-safe subset) ──────────────────
  // Lets any page — signed in or not — hide UI for a feature an admin has
  // flipped off in /admin/ops (testnet launch: hide "Buy Credits" while
  // purchasing isn't ready, etc), without needing admin auth to check.

  getFeatureFlags: publicProcedure.query(() => getPublicFeatureFlags()),

  // ── ETH Price (for frontend conversion) ────────────────────────

  getEthPrice: publicProcedure.query(async () => {
    const cfg = await getPlatformConfig();
    return { ethPriceUsd: cfg.ethPriceUsd, updatedAt: new Date().toISOString() };
  }),

  // ── Order Reconciliation (admin-only) — INFRA-01 ──────────────

  reconcile: adminProcedure
    .input(
      z.object({
        txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'Invalid transaction hash'),
        chainId: z.number(),
      })
    )
    .mutation(async ({ input }) => {
      return reconcileSingleOrder(input.txHash, input.chainId);
    }),

  reconcileAll: adminProcedure.mutation(async () => {
    return reconcileOrders();
  }),
});
