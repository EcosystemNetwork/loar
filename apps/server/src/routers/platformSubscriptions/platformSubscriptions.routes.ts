/**
 * Platform Subscription Router: the LOAR plans and the caller's current plan.
 *
 * Tiers: Starter, Plus, Ultra (popular), Business
 * Each tier includes monthly credits. No payment provider is connected, so
 * plans are listed but cannot be bought or renewed.
 */
import { publicProcedure, sessionProcedure, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { isPaidPlanActive } from '../../services/universe-quota';

/** Annual price is the discounted per-month rate, so a year is that rate times 12. */
export function platformSubscriptionQuote(
  tier: Pick<SubscriptionTier, 'monthlyPriceUsd' | 'annualPriceUsd' | 'monthlyCredits'>,
  billing: 'monthly' | 'annual'
): { periodMonths: number; priceUsd: number; credits: number } {
  const periodMonths = billing === 'annual' ? 12 : 1;
  const priceUsd =
    (billing === 'annual' ? tier.annualPriceUsd : tier.monthlyPriceUsd) * periodMonths;
  return {
    periodMonths,
    priceUsd,
    credits: tier.monthlyCredits * periodMonths,
  };
}

// ── Tier definitions ─────────────────────────────────────────────────

export interface SubscriptionTierFeatures {
  maxVideoQuality: 'standard' | 'premium';
  maxConcurrentJobs: number;
  priorityQueue: boolean;
  privateContent: boolean;
  apiAccess: boolean;
  maxStorageGb: number;
  teamSeats: number;
  commercialLicense: boolean;
  customModels: boolean;
  dedicatedSupport: boolean;
}

export interface SubscriptionTier {
  id: string;
  name: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number; // per month when billed annually
  monthlyCredits: number;
  popular?: boolean;
  features: SubscriptionTierFeatures;
  featureList: string[]; // UI display bullets
}

// Credits are sized so every plan costs about $0.010 a credit monthly
// ($0.008 annually), below one-time packs (~$0.0108). A credit costs us about
// $0.0074 at the provider (creditCost = provider USD x 1.35 / $0.01), so a
// fully used annual plan still covers provider cost and card fees.
const PLATFORM_TIERS: SubscriptionTier[] = [
  {
    id: 'starter',
    name: 'Starter',
    monthlyPriceUsd: 15,
    annualPriceUsd: 12,
    monthlyCredits: 1500,
    features: {
      maxVideoQuality: 'standard',
      maxConcurrentJobs: 1,
      priorityQueue: false,
      privateContent: false,
      apiAccess: false,
      maxStorageGb: 5,
      teamSeats: 0,
      commercialLicense: false,
      customModels: false,
      dedicatedSupport: false,
    },
    featureList: [
      '1,500 credits/month',
      'Unlimited universes',
      '720p video generation',
      '1 concurrent job',
      '5 GB storage',
      'Community support',
    ],
  },
  {
    id: 'plus',
    name: 'Plus',
    monthlyPriceUsd: 40,
    annualPriceUsd: 32,
    monthlyCredits: 4000,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 3,
      priorityQueue: false,
      privateContent: true,
      apiAccess: false,
      maxStorageGb: 25,
      teamSeats: 0,
      commercialLicense: false,
      customModels: false,
      dedicatedSupport: false,
    },
    featureList: [
      '4,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '3 concurrent jobs',
      '25 GB storage',
      'Private content',
      'All AI models',
    ],
  },
  {
    id: 'ultra',
    name: 'Ultra',
    monthlyPriceUsd: 80,
    annualPriceUsd: 64,
    monthlyCredits: 8000,
    popular: true,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 5,
      priorityQueue: true,
      privateContent: true,
      apiAccess: true,
      maxStorageGb: 100,
      teamSeats: 0,
      commercialLicense: true,
      customModels: true,
      dedicatedSupport: false,
    },
    featureList: [
      '8,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '5 concurrent jobs',
      'Priority queue',
      '100 GB storage',
      'API access',
      'Commercial license',
      'Custom model training',
    ],
  },
  {
    id: 'business',
    name: 'Business',
    monthlyPriceUsd: 150,
    annualPriceUsd: 120,
    monthlyCredits: 15000,
    features: {
      maxVideoQuality: 'premium',
      maxConcurrentJobs: 10,
      priorityQueue: true,
      privateContent: true,
      apiAccess: true,
      maxStorageGb: 500,
      teamSeats: 5,
      commercialLicense: true,
      customModels: true,
      dedicatedSupport: true,
    },
    featureList: [
      '15,000 credits/month',
      'Unlimited universes',
      '4K video generation',
      '10 concurrent jobs',
      'Priority queue',
      '500 GB storage',
      'API access',
      'Commercial license',
      'Custom model training',
      '5 team seats',
      'Dedicated support',
    ],
  },
];

// ── Firestore helpers ────────────────────────────────────────────────

const subscriptionsCol = () => db.collection('platformSubscriptions');

async function getUserSubscription(uid: string) {
  const doc = await subscriptionsCol().doc(uid.toLowerCase()).get();
  if (!doc.exists) return null;
  return doc.data() as {
    uid: string;
    tierId: string;
    status: string;
    currentPeriodStart: any;
    currentPeriodEnd: any;
    creditsRefreshedAt: any;
    createdAt: any;
    updatedAt: any;
  };
}

// ── Router ───────────────────────────────────────────────────────────

export const platformSubscriptionsRouter = router({
  /** Get all subscription tiers with pricing */
  getTiers: publicProcedure.query(async () => {
    return PLATFORM_TIERS;
  }),

  /** Get the current user's active subscription */
  getMySubscription: sessionProcedure.query(async ({ ctx }) => {
    const sub = await getUserSubscription(ctx.user.uid);
    if (!sub) return null;

    const tier = PLATFORM_TIERS.find((t) => t.id === sub.tierId);
    return {
      uid: sub.uid,
      tierId: sub.tierId,
      status: sub.status,
      active: isPaidPlanActive(sub),
      tier: tier ?? null,
      currentPeriodStart:
        sub.currentPeriodStart?.toDate?.()?.toISOString?.() ?? sub.currentPeriodStart,
      currentPeriodEnd: sub.currentPeriodEnd?.toDate?.()?.toISOString?.() ?? sub.currentPeriodEnd,
      creditsRefreshedAt:
        sub.creditsRefreshedAt?.toDate?.()?.toISOString?.() ?? sub.creditsRefreshedAt,
    };
  }),
});
