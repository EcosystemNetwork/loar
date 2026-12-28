// ── Asset types mirroring PRD 2 data model ──────────────────────

export type AssetKind =
  | 'universe'
  | 'character'
  | 'episode'
  | 'thing'
  | 'subscription'
  | 'draft'
  | 'revenue';

export interface Universe {
  id: string;
  address: string;
  creator: string;
  imageUrl: string;
  description: string;
  name?: string;
  createdAt: string;
}

export interface Subscription {
  id: string;
  universeId: string;
  universeName?: string;
  universeImageUrl?: string;
  tier: 'FREE' | 'BASIC' | 'PREMIUM' | 'VIP';
  startedAt: string | null;
  expiresAt: string | null;
  autoRenew: boolean;
  active: boolean;
  amount?: string;
}

export interface CreditBalance {
  balance: number;
  totalPurchased: number;
  totalSpent: number;
  totalBonusReceived: number;
  totalFiatPurchases: number;
}

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  fiatPriceUsd: number;
  popular: boolean;
  active: boolean;
}

export interface Draft {
  id: string;
  title: string;
  prompt: string;
  imageUrl: string | null;
  videoUrl: string | null;
  model: string | null;
  tags: string[];
  status: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PortfolioSummary {
  creditsBalance: number;
  activeSubscriptions: number;
  universesOwned: number;
  draftsCount: number;
}
