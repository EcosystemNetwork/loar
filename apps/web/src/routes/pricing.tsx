/**
 * Pricing Page — Higgsfield-style subscription tier cards.
 *
 * Dark card layout with monthly/annual toggle, highlighted "popular" tier,
 * and feature bullet lists. No payment provider is connected, so plans
 * cannot be bought here yet.
 */
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { Button } from '@/components/ui/button';
import { Check, Zap, Crown, Rocket, Building2, Loader2, Sparkles } from 'lucide-react';
import { ErrorState } from '@/components/states';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/pricing')({
  head: () =>
    pageHead(
      'Pricing',
      'LOAR plans and credit packs for AI video, image, voice, music and 3D generation.'
    ),
  component: PricingPage,
});

const TIER_ICONS: Record<string, React.ReactNode> = {
  starter: <Zap className="h-5 w-5" />,
  plus: <Rocket className="h-5 w-5" />,
  ultra: <Crown className="h-5 w-5" />,
  business: <Building2 className="h-5 w-5" />,
};

// One brand, one highlighted plan: the server-flagged `popular` tier gets the
// primary accent; every other tier is neutral. No per-tier rainbow.
const tierBorder = (popular: boolean) => (popular ? 'border-primary' : 'border-border');
const tierButton = (popular: boolean) =>
  popular
    ? 'bg-primary hover:bg-primary/90 text-primary-foreground'
    : 'border border-border bg-transparent hover:bg-muted text-foreground';
const TIER_BADGE = 'bg-muted text-foreground/80';

function PricingPage() {
  const navigate = useNavigate();
  const { isAuthenticated } = useWalletAuth();
  const [billing, setBilling] = useState<'monthly' | 'annual'>('monthly');

  const {
    data: tiers,
    isLoading,
    isError,
    refetch: refetchTiers,
  } = useQuery({
    queryKey: ['subscription-tiers'],
    queryFn: () => trpcClient.platformSubscriptions.getTiers.query(),
  });

  const { data: mySub } = useQuery({
    queryKey: ['my-subscription'],
    queryFn: () => trpcClient.platformSubscriptions.getMySubscription.query(),
    enabled: isAuthenticated,
  });

  const currentTierId = mySub?.active ? mySub.tierId : undefined;

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-6xl mx-auto px-4 py-12 md:py-20">
        {/* Header */}
        <div className="text-center mb-12">
          <h1 className="text-3xl md:text-5xl font-bold mb-3 tracking-tight">Pick your plan</h1>
          <p className="text-muted-foreground text-sm md:text-base max-w-xl mx-auto">
            Free accounts can create 3 universes. Every plan removes the limit and adds monthly
            credits.
            <br />
            Plans can&apos;t be bought right now. Check back soon.
          </p>

          {/* Billing toggle */}
          <div className="flex items-center justify-center gap-3 mt-8">
            <button
              onClick={() => setBilling('monthly')}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                billing === 'monthly'
                  ? 'bg-white text-black'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              Monthly
            </button>
            <button
              onClick={() => setBilling('annual')}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
                billing === 'annual'
                  ? 'bg-white text-black'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              Annual
              <span className="text-[10px] font-semibold bg-primary/15 text-primary px-1.5 py-0.5 rounded-full">
                Save 20%
              </span>
            </button>
          </div>
        </div>

        {/* Tier cards */}
        {isError ? (
          <ErrorState title="Couldn’t load plans" onRetry={() => refetchTiers()} />
        ) : isLoading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-5">
            {(tiers ?? []).map((tier: any) => {
              const isPopular = tier.popular;
              const isCurrent = currentTierId === tier.id;
              const price = billing === 'annual' ? tier.annualPriceUsd : tier.monthlyPriceUsd;
              const originalPrice = billing === 'annual' ? tier.monthlyPriceUsd : null;
              const borderColor = tierBorder(!!isPopular);

              return (
                <div
                  key={tier.id}
                  className={`relative rounded-2xl border-2 ${borderColor} bg-zinc-900/80 backdrop-blur p-6 flex flex-col ${
                    isPopular ? 'lg:-mt-4 lg:mb-0 lg:pb-8 shadow-xl shadow-primary/10' : ''
                  }`}
                >
                  {/* Popular badge */}
                  {isPopular && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                      <span className="bg-primary text-primary-foreground text-[10px] font-semibold px-3 py-1 rounded-full flex items-center gap-1">
                        <Sparkles className="h-3 w-3" />
                        Most popular
                      </span>
                    </div>
                  )}

                  {/* Tier header */}
                  <div className="mb-4">
                    <div className="flex items-center gap-2 mb-1">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full ${TIER_BADGE}`}
                      >
                        {TIER_ICONS[tier.id]}
                        {tier.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 mt-3 mb-1">
                      <span className="text-sm text-muted-foreground">
                        <Zap className="h-3.5 w-3.5 inline mr-1" />
                        {tier.monthlyCredits.toLocaleString()} credits/mo
                      </span>
                    </div>
                  </div>

                  {/* Price */}
                  <div className="mb-5">
                    <div className="flex items-baseline gap-2">
                      {originalPrice && (
                        <span className="text-lg text-muted-foreground/50 line-through">
                          ${originalPrice}
                        </span>
                      )}
                      <span className="text-4xl font-bold">${price}</span>
                    </div>
                    <span className="text-xs text-muted-foreground">/month</span>
                  </div>

                  {/* CTA */}
                  <div className="mb-6">
                    {isCurrent ? (
                      <div className="w-full py-2.5 px-4 rounded-lg text-sm font-semibold bg-primary/10 text-primary border border-primary/30 text-center flex items-center justify-center gap-2">
                        <Check className="h-4 w-4" />
                        Current Plan
                      </div>
                    ) : (
                      <button
                        disabled
                        className={`w-full py-2.5 px-4 rounded-lg text-sm font-semibold disabled:opacity-50 ${tierButton(!!isPopular)}`}
                      >
                        Not available yet
                      </button>
                    )}
                  </div>

                  {/* Divider */}
                  <div className="border-t border-border mb-4" />

                  {/* Feature list */}
                  <div className="space-y-2.5 flex-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-3">
                      What's included
                    </p>
                    {tier.featureList.map((feature: string, i: number) => (
                      <div key={i} className="flex items-start gap-2">
                        <Check
                          className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${
                            isPopular ? 'text-primary' : 'text-muted-foreground'
                          }`}
                        />
                        <span className="text-xs text-foreground/80">{feature}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Bottom section */}
        <div className="text-center mt-12 space-y-4">
          <p className="text-muted-foreground text-sm">
            Want to see your usage? Check your{' '}
            <button
              onClick={() => navigate({ to: '/credits' })}
              className="text-primary underline underline-offset-2 hover:text-primary/80"
            >
              credit balance
            </button>
            .
          </p>

          {mySub?.active && (
            <div className="inline-flex items-center gap-2 bg-muted/50 border border-border rounded-lg px-4 py-2 text-sm">
              <Check className="h-4 w-4 text-green-400" />
              <span className="text-foreground/80">
                You're on the <strong>{mySub.tier?.name}</strong> plan
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
