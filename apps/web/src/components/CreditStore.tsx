/**
 * CreditStore: credit packs and plans. There is no pay step until a payment
 * provider is connected; the server keeps `purchaseEnabled` off until then.
 */
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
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
  const { purchaseEnabled } = useFeatureFlags();

  const { data: packages, isLoading } = useQuery({
    queryKey: ['creditPackages'],
    queryFn: () => trpcClient.credits.getPackages.query(),
  });

  const { data: balance } = useQuery({
    queryKey: ['credit-balance'],
    queryFn: () => trpcClient.credits.getBalance.query(),
  });

  const pkgs = (packages || []) as CreditPackage[];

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

      {/* Off until a payment provider is connected */}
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

            return (
              <div
                key={pkg.id}
                className="text-left p-4 rounded-lg border border-border bg-muted/50 relative"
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
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
