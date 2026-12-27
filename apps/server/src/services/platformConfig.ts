/**
 * Platform Configuration Service
 *
 * Centralises every fee, rate, and platform parameter in a single Firestore
 * document (`platformConfig/fees`).  All values have code-level defaults so
 * the platform works before the first admin write.
 *
 * The admin tRPC router (`admin.routes.ts`) is the only place that writes to
 * this collection.  All other routers call `getPlatformConfig()` to read it.
 *
 * Firestore document: platformConfig/fees
 */

import { db } from '../lib/firebase';
import {
  CARTESIA_FLAGS,
  resolveCartesiaFeatures,
  type CartesiaConfigKey,
  type CartesiaFeatures,
} from '../lib/cartesia-flags';
import { PLATFORM_MARKUP } from './credits/pricing';
import { resolvePurchaseEnabled } from '../lib/purchase-flag';

// ── Default values ────────────────────────────────────────────────────────

export interface PlatformConfig extends Record<CartesiaConfigKey, boolean> {
  // ── Credit pricing ────────────────────────────────────────────────
  /** Price multiplier on provider cost for card / ETH / crypto (1.35 = LOAR's 35% take) */
  fiatMargin: number;
  /** Price multiplier on provider cost for $LOAR payments (1.35 = 35%) */
  loarMargin: number;
  /** Bonus credits awarded on $LOAR purchases as a fraction of base (e.g. 0.1 = 10%) */
  loarCreditBonusFraction: number;
  /** Base cost per credit in USD (provider cost) */
  baseCreditCostUsd: number;

  // ── Universe mint fee ─────────────────────────────────────────────
  /** ETH fee required to mint a universe — informational (enforced on-chain) */
  universeMintFeeEth: number;
  /** Fraction of mint fee sent to LP recipient (e.g. 0.5 = 50%) */
  mintFeeLpFraction: number;
  /** Credits awarded to the universe credit pool from the mint fee */
  universeMintCredits: number;

  // ── Marketplace / digital products ───────────────────────────────
  /** Platform fee on all digital product sales in basis points (1500 = 15%) */
  marketplacePlatformFeeBps: number;

  // ── Collaborations ────────────────────────────────────────────────
  /** Platform cut of collab revenue in basis points */
  collabPlatformFeeBps: number;

  // ── Subscriptions ─────────────────────────────────────────────────
  /** Platform cut of subscription revenue in basis points (0 = creator keeps 100%) */
  subscriptionPlatformFeeBps: number;

  // ── NFT / Episode mints ───────────────────────────────────────────
  /** Platform cut of NFT mint revenue in basis points */
  nftPlatformFeeBps: number;

  // ── ETH pricing ───────────────────────────────────────────────────
  /** Current ETH/USD price — used to compute expected wei for credit purchases */
  ethPriceUsd: number;

  // ── Affiliates & quests ───────────────────────────────────────────
  /** $LOAR awarded to referrer per successful referral */
  affiliateReferrerLoar: number;
  /** $LOAR awarded to new user on referral sign-up */
  affiliateNewUserLoar: number;

  // ── Feature kill switches ─────────────────────────────────────────
  // Flip any of these to `false` to instantly stop the matching action path
  // server-side. Circuit breakers handle *provider* failures; these are for
  // *product* failures (abuse surge, billing incident, on-chain halt).
  /** Allow new AI generation jobs to be queued or run. */
  generationEnabled: boolean;
  /** Allow universe / episode / NFT mint writes. */
  mintingEnabled: boolean;
  /** Allow credit purchases (card, ETH, $LOAR). */
  purchaseEnabled: boolean;
  /** Allow new user profile creation. */
  registrationEnabled: boolean;

  // ── Deepgram voice features ───────────────────────────────────────
  /** "Speak" buttons that dictate prompts and scripts. */
  voiceDictationEnabled: boolean;
  /** Hands-free spoken conversations with characters, charged per turn. */
  characterTalkEnabled: boolean;
  /** Draft (Deepgram) takes for script lines in Voice Studio. */
  draftVoicesEnabled: boolean;
  /** Let users pay credits to run on LOAR's Deepgram key. Off = BYOK only. */
  sharedDeepgramKeyEnabled: boolean;

  // ── Optional integrations ─────────────────────────────────────────
  /**
   * Master switch for the AI showrunner (plot holes, episode writing, shot
   * checks), which runs on Nebius Token Factory. Also needs `NEBIUS_API_KEY`.
   */
  showrunnerEnabled: boolean;

  // ── Per-user spend caps ───────────────────────────────────────────
  /** Enforce the monthly spend cap — turn off for load tests / internal runs. */
  monthlySpendCapEnabled: boolean;
  /** Maximum credits a wallet may spend in a rolling 30-day window. */
  monthlySpendCapCredits: number;
  /** Enforce the daily spend cap — second-layer backstop for bursty abuse. */
  dailySpendCapEnabled: boolean;
  /** Maximum credits a wallet may spend in a rolling 24-hour window. */
  dailySpendCapCredits: number;

  // ── Homepage curation ─────────────────────────────────────────────
  /**
   * The only universes the homepage shows, in display order (EVM address,
   * Solana id or off-chain id). Empty = the homepage shows no universes; it
   * never falls back to an automatic pick. Read publicly via `universes.getFeatured` — keep this
   * field free of anything sensitive, unlike the rest of this config.
   */
  featuredUniverseIds: string[];

  // ── Per-page featured slots ───────────────────────────────────────
  // Same contract as `featuredUniverseIds`: public via `getPublicFeatured`,
  // empty = the page keeps its automatic pick.
  /** Content doc ids pinned, in order, to the front of /discover's trending row. */
  featuredDiscoverContentIds: string[];
  /** Content doc ids shown, in order, in the "Featured" row atop /videos. */
  featuredVideoContentIds: string[];
  /** Entity id that replaces the wiki front page's daily-rotating featured entry. '' = rotate. */
  featuredWikiEntityId: string;
  /** Launchpad token address that replaces /tokens' King of the Hill. '' = highest market cap. */
  featuredTokenAddress: string;

  // ── Metadata ─────────────────────────────────────────────────────
  updatedAt?: Date;
  updatedBy?: string;
}

export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  // LOAR's 35% take (services/credits/pricing.ts). A value stored in
  // platformConfig/fees overrides these.
  fiatMargin: PLATFORM_MARKUP,
  loarMargin: PLATFORM_MARKUP,
  loarCreditBonusFraction: 0.1,
  baseCreditCostUsd: 0.008,

  universeMintFeeEth: 0.05,
  mintFeeLpFraction: 0.5,
  universeMintCredits: parseInt(process.env.UNIVERSE_MINT_CREDITS ?? '5000', 10),

  marketplacePlatformFeeBps: 1500, // 15%

  collabPlatformFeeBps: 500, // 5%
  subscriptionPlatformFeeBps: 0, // creators keep 100%
  nftPlatformFeeBps: 1500, // 15%

  ethPriceUsd: 3000,

  affiliateReferrerLoar: 100,
  affiliateNewUserLoar: 50,

  generationEnabled: true,
  mintingEnabled: true,
  // Points are no longer sold — generation is BYOK. Webhook/reconciliation
  // stay wired up for in-flight orders; admins can re-enable if needed.
  purchaseEnabled: false,
  registrationEnabled: true,

  // Cartesia voice features: off until an admin turns them on in /admin/ops.
  ...(Object.fromEntries(Object.values(CARTESIA_FLAGS).map((key) => [key, false])) as Record<
    CartesiaConfigKey,
    boolean
  >),
  voiceDictationEnabled: false,
  characterTalkEnabled: false,
  draftVoicesEnabled: false,
  sharedDeepgramKeyEnabled: true,
  showrunnerEnabled: false,

  // Credits/points retired (BYOK) — spend caps no longer apply. Kept in the
  // config shape so admin tooling and `assertSpendAllowed` still compile;
  // flip back on only if a metered tier is reintroduced.
  monthlySpendCapEnabled: false,
  monthlySpendCapCredits: 2000,
  dailySpendCapEnabled: false,
  dailySpendCapCredits: 500,

  featuredUniverseIds: [],
  featuredDiscoverContentIds: [],
  featuredVideoContentIds: [],
  featuredWikiEntityId: '',
  featuredTokenAddress: '',
};

// ── Simple in-process cache (TTL: 60 s) ──────────────────────────────────

let _cache: PlatformConfig | null = null;
let _cacheTs = 0;
const CACHE_TTL_MS = 60_000;

export async function getPlatformConfig(): Promise<PlatformConfig> {
  const now = Date.now();
  if (_cache && now - _cacheTs < CACHE_TTL_MS) return _cache;

  try {
    const doc = await db.collection('platformConfig').doc('fees').get();
    if (doc.exists) {
      const data = doc.data() as Partial<PlatformConfig>;
      _cache = { ...DEFAULT_PLATFORM_CONFIG, ...data };
    } else {
      _cache = { ...DEFAULT_PLATFORM_CONFIG };
    }
  } catch {
    _cache = { ...DEFAULT_PLATFORM_CONFIG };
  }

  _cacheTs = now;
  return _cache;
}

/** Invalidate the in-process cache (called after admin writes) */
export function invalidatePlatformConfigCache() {
  _cache = null;
  _cacheTs = 0;
}

/** Helper: convert BPS to a multiplier (1500 bps → 0.15) */
export function bpsToFraction(bps: number): number {
  return bps / 10_000;
}

/** Helper: compute platform fee amount from a total */
export function calcPlatformFee(totalWei: bigint, feeBps: number): bigint {
  return (totalWei * BigInt(feeBps)) / BigInt(10_000);
}

// ── Kill switches ────────────────────────────────────────────────────────

export type FeatureKey =
  | 'generation'
  | 'minting'
  | 'purchase'
  | 'registration'
  | 'voiceDictation'
  | 'characterTalk'
  | 'draftVoices'
  | 'sharedDeepgramKey';

const FEATURE_KEY_MAP: Record<FeatureKey, keyof PlatformConfig> = {
  generation: 'generationEnabled',
  minting: 'mintingEnabled',
  purchase: 'purchaseEnabled',
  registration: 'registrationEnabled',
  voiceDictation: 'voiceDictationEnabled',
  characterTalk: 'characterTalkEnabled',
  draftVoices: 'draftVoicesEnabled',
  sharedDeepgramKey: 'sharedDeepgramKeyEnabled',
};

/**
 * Returns whether the named feature is currently enabled.
 * Fails open when the config fetch fails — circuit breakers and rate limits
 * are the last line of defence, not this.
 */
function resolvedPurchaseEnabled(cfg: PlatformConfig): boolean {
  return resolvePurchaseEnabled({
    stored: cfg.purchaseEnabled,
    stripeConfigured: !!process.env.STRIPE_SECRET_KEY,
    envOverride: process.env.PURCHASE_ENABLED,
  });
}

/** Fails closed: off unless an admin turned it on and the server has a key. */
function showrunnerAvailable(cfg: PlatformConfig): boolean {
  return cfg.showrunnerEnabled === true && Boolean(process.env.NEBIUS_API_KEY);
}

export async function isShowrunnerEnabled(): Promise<boolean> {
  return showrunnerAvailable(await getPlatformConfig());
}

export async function isFeatureEnabled(feature: FeatureKey): Promise<boolean> {
  const cfg = await getPlatformConfig();
  // Purchasing follows the same resolution the client sees in
  // getPublicFeatureFlags, so the UI never offers a purchase the server rejects.
  if (feature === 'purchase') return resolvedPurchaseEnabled(cfg);
  const flagName = FEATURE_KEY_MAP[feature];
  const value = cfg[flagName];
  return value !== false;
}

/**
 * Throws a user-visible error when the feature is disabled.
 * Call at the top of write routes (generation jobs, mints, credit purchases,
 * registrations) so disabling the switch instantly closes new work.
 */
export async function assertFeatureEnabled(feature: FeatureKey): Promise<void> {
  if (!(await isFeatureEnabled(feature))) {
    throw new FeatureDisabledError(feature);
  }
}

/**
 * Public-safe subset of the kill switches — for client UI gating (hiding a
 * "Buy Credits" button, disabling a mint action, etc). Everything else in
 * PlatformConfig (margins, treasury math) stays admin-only.
 */
export async function getPublicFeatureFlags(): Promise<
  Pick<
    PlatformConfig,
    | 'generationEnabled'
    | 'mintingEnabled'
    | 'purchaseEnabled'
    | 'registrationEnabled'
    | 'voiceDictationEnabled'
    | 'characterTalkEnabled'
    | 'draftVoicesEnabled'
  > & {
    /** Hybrid credits on (`CREDITS_ENABLED`): users without a key can pay in credits. */
    creditsEnabled: boolean;
    /** Which Cartesia voice features the admin has turned on. */
    cartesia: CartesiaFeatures;
    /** AI showrunner is switched on and has a key. */
    showrunnerEnabled: boolean;
  }
> {
  const cfg = await getPlatformConfig();
  return {
    creditsEnabled: (process.env.CREDITS_ENABLED ?? '').toLowerCase() === 'true',
    generationEnabled: cfg.generationEnabled,
    mintingEnabled: cfg.mintingEnabled,
    // Stored default is false (BYOK-era). A configured Stripe account turns
    // checkout on without a code change. PURCHASE_ENABLED=false still kills it.
    purchaseEnabled: resolvedPurchaseEnabled(cfg),
    registrationEnabled: cfg.registrationEnabled,
    cartesia: resolveCartesiaFeatures(cfg),
    voiceDictationEnabled: cfg.voiceDictationEnabled,
    characterTalkEnabled: cfg.characterTalkEnabled,
    draftVoicesEnabled: cfg.draftVoicesEnabled,
    showrunnerEnabled: showrunnerAvailable(cfg),
  };
}

export type PublicFeatured = Pick<
  PlatformConfig,
  | 'featuredUniverseIds'
  | 'featuredDiscoverContentIds'
  | 'featuredVideoContentIds'
  | 'featuredWikiEntityId'
  | 'featuredTokenAddress'
>;

/** Admin-curated featured slots for every page — the only curation fields safe to expose publicly. */
export async function getPublicFeatured(): Promise<PublicFeatured> {
  const cfg = await getPlatformConfig();
  return {
    featuredUniverseIds: cfg.featuredUniverseIds ?? [],
    featuredDiscoverContentIds: cfg.featuredDiscoverContentIds ?? [],
    featuredVideoContentIds: cfg.featuredVideoContentIds ?? [],
    featuredWikiEntityId: cfg.featuredWikiEntityId ?? '',
    featuredTokenAddress: cfg.featuredTokenAddress ?? '',
  };
}

export class FeatureDisabledError extends Error {
  readonly code = 'FEATURE_DISABLED';
  readonly feature: FeatureKey;
  constructor(feature: FeatureKey) {
    super(`The ${feature} feature is temporarily disabled by the platform. ` + `Try again later.`);
    this.feature = feature;
    this.name = 'FeatureDisabledError';
  }
}
