/**
 * CreditStore — Purchase generation credits with credit card.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { StripeCardForm, stripePromise } from '@/components/StripeCardForm';
import { trpcClient } from '@/utils/trpc';
import { toast } from 'sonner';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';

interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  fiatPriceUsd: number;
  popular: boolean;
}

/* ------------------------------------------------------------------ */
/*  Card payment section — handles intent creation + Elements mount   */
/* ------------------------------------------------------------------ */
function CardPaymentSection({
  pkg,
  onSuccess,
}: {
  pkg: CreditPackage;
  onSuccess: (paymentIntentId: string) => void;
}) {
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [paymentIntentId, setPaymentIntentId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);

  const startCardPayment = async () => {
    setIsCreating(true);
    try {
      const { available } = await trpcClient.stripe.isAvailable.query();
      if (!available) {
        toast.error('Card payments are not yet configured. Please try again later.');
        setIsCreating(false);
        return;
      }

      if (!stripePromise) {
        toast.error(
          'Stripe is not configured. Add VITE_STRIPE_PUBLISHABLE_KEY to your environment.'
        );
        setIsCreating(false);
        return;
      }

      const result = await trpcClient.stripe.createPaymentIntent.mutate({
        packageId: pkg.id,
      });

      setClientSecret(result.clientSecret);
      setPaymentIntentId(result.paymentIntentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start card payment');
    } finally {
      setIsCreating(false);
    }
  };

  // If we have a clientSecret, show the Stripe Elements form
  if (clientSecret && paymentIntentId && stripePromise) {
    return (
      <StripeCardForm
        clientSecret={clientSecret}
        onSuccess={() => onSuccess(paymentIntentId)}
        onCancel={() => {
          setClientSecret(null);
          setPaymentIntentId(null);
        }}
      />
    );
  }

  // Otherwise show the "Pay with Card" button
  return (
    <button
      disabled={isCreating}
      onClick={startCardPayment}
      className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg transition-colors"
    >
      {isCreating ? 'Setting up...' : 'Pay with Card'}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Monthly plans — subscriptions live on /pricing; surface them here  */
/*  so the signed-in buy path (header balance → /credits) offers them. */
/* ------------------------------------------------------------------ */
type PlanTier = {
  id: string;
  name: string;
  monthlyPriceUsd: number;
  monthlyCredits: number;
  popular?: boolean;
};

function MonthlyPlans({ onNavigate }: { onNavigate?: () => void }) {
  const { data: tiers } = useQuery({
    queryKey: ['subscription-tiers'],
    queryFn: () => trpcClient.platformSubscriptions.getTiers.query(),
    staleTime: 60_000,
  });
  const list = (tiers ?? []) as PlanTier[];
  if (list.length === 0) return null;

  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <div className="text-sm font-bold text-foreground">Monthly plans</div>
          <div className="text-xs text-muted-foreground">
            Credits every month, no universe limit. Cancel anytime.
          </div>
        </div>
        <Link
          to="/pricing"
          onClick={onNavigate}
          className="shrink-0 text-xs font-semibold px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
        >
          See plans
        </Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {list.map((t) => (
          <Link
            key={t.id}
            to="/pricing"
            onClick={onNavigate}
            className={`rounded-md border p-2.5 text-left transition-colors hover:border-primary/60 ${
              t.popular ? 'border-primary/50 bg-background' : 'border-border bg-background/60'
            }`}
          >
            <div className="text-xs font-semibold text-foreground">{t.name}</div>
            <div className="text-base font-bold text-foreground">
              ${t.monthlyPriceUsd}
              <span className="text-[10px] font-normal text-muted-foreground">/mo</span>
            </div>
            <div className="text-[10px] text-muted-foreground">
              {t.monthlyCredits.toLocaleString()} credits/mo
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main CreditStore component                                        */
/* ------------------------------------------------------------------ */
export function CreditStore({ onClose }: { onClose?: () => void }) {
  const [selectedPkg, setSelectedPkg] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { purchaseEnabled } = useFeatureFlags();

  const { data: packages, isLoading } = useQuery({
    queryKey: ['creditPackages'],
    queryFn: () => trpcClient.credits.getPackages.query(),
  });

  const { data: balance } = useQuery({
    queryKey: ['credit-balance'],
    queryFn: () => trpcClient.credits.getBalance.query(),
  });

  const purchaseFiatMutation = useMutation({
    mutationFn: (params: {
      packageId: string;
      paymentMethod: 'card' | 'eth' | 'crypto';
      paymentRef: string;
      chainId?: number;
    }) => trpcClient.credits.purchaseWithFiat.mutate(params),
    onSuccess: (data) => {
      if (data.idempotent) {
        toast.success(`Credits already issued for this payment (${data.creditsAdded}).`);
      } else {
        toast.success(`Added ${data.creditsAdded} credits!`);
      }
      queryClient.invalidateQueries({ queryKey: ['credit-balance'] });
      setSelectedPkg(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Purchase failed');
    },
  });

  const pkgs = (packages || []) as CreditPackage[];

  const handleCardSuccess = async (paymentIntentId: string) => {
    const pkg = pkgs.find((p) => p.id === selectedPkg);
    if (!pkg) return;
    // Close the form immediately so a stuck "Pay" button can't double-submit
    // while we're awaiting the server. The mutation toast reports the outcome.
    setSelectedPkg(null);
    toast.info('Payment confirmed! Issuing credits...');
    try {
      await purchaseFiatMutation.mutateAsync({
        packageId: pkg.id,
        paymentMethod: 'card' as const,
        paymentRef: paymentIntentId,
      });
    } catch {
      // onError handler already toasts
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-foreground">Buy Credits</h2>
          <div className="text-xs text-muted-foreground mt-0.5">
            <span className="text-violet-400 font-bold">{balance?.balance || 0}</span> credits
          </div>
        </div>
        {onClose && (
          <button onClick={onClose} className="text-zinc-400 hover:text-foreground text-sm">
            Close
          </button>
        )}
      </div>

      <MonthlyPlans onNavigate={onClose} />

      <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        One-time credit packs
      </div>

      {/* Purchasing disabled by admin (/admin/ops "Credit purchase" kill switch) */}
      {!purchaseEnabled ? (
        <div className="text-center text-muted-foreground text-sm py-8 border border-border rounded-lg bg-muted/30">
          Credit purchasing is temporarily unavailable. Check back soon.
        </div>
      ) : isLoading ? (
        <div className="text-center text-muted-foreground py-8">Loading packages...</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {pkgs.map((pkg) => {
            const price = pkg.fiatPriceUsd;
            const bonus = pkg.bonusCredits;
            const total = pkg.credits + bonus;
            const perCredit = Math.round((price / total) * 1000) / 1000;
            const isSelected = selectedPkg === pkg.id;

            return (
              <button
                key={pkg.id}
                onClick={() => setSelectedPkg(pkg.id)}
                className={`text-left p-4 rounded-lg border transition-all relative ${
                  isSelected
                    ? 'border-violet-500 bg-violet-500/10 ring-1 ring-violet-500/30'
                    : 'border-border bg-muted/50 hover:border-muted-foreground/40'
                }`}
              >
                {pkg.popular && (
                  <span className="absolute -top-2 right-3 text-[9px] bg-violet-600 text-white px-2 py-0.5 rounded-full font-bold">
                    POPULAR
                  </span>
                )}

                <div className="text-sm font-bold text-foreground">{pkg.name}</div>
                <div className="text-2xl font-bold text-foreground mt-1">
                  {pkg.credits.toLocaleString()}
                  <span className="text-xs font-normal text-muted-foreground ml-1">credits</span>
                </div>

                {bonus > 0 && (
                  <div className="text-xs text-green-400 mt-0.5">+{bonus} bonus credits</div>
                )}

                <div className="mt-3 pt-2 border-t border-border/50">
                  <span className="text-lg font-bold text-foreground">${price.toFixed(2)}</span>
                  <div className="text-[10px] text-muted-foreground">
                    {perCredit.toFixed(3)}/credit
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Purchase Button */}
      {purchaseEnabled && selectedPkg && (
        <div className="pt-2">
          {(() => {
            const pkg = pkgs.find((p) => p.id === selectedPkg);
            if (!pkg) return null;
            return <CardPaymentSection key={pkg.id} pkg={pkg} onSuccess={handleCardSuccess} />;
          })()}
        </div>
      )}
    </div>
  );
}
