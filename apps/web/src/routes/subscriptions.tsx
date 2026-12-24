/**
 * Subscription Management Page — View and manage active subscriptions.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWalletAuth } from '@/lib/wallet-auth';
import { useMySubscriptions } from '@/hooks/useRevenue';
import { trpcClient } from '@/utils/trpc';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  CreditCard,
  Calendar,
  Shield,
  XCircle,
  Loader2,
  Crown,
  Zap,
  ArrowRight,
} from 'lucide-react';
import { SignInPrompt } from '@/components/SignInPrompt';

export const Route = createFileRoute('/subscriptions')({
  component: SubscriptionsPage,
});

const TIER_COLORS: Record<string, string> = {
  BASIC: 'bg-foreground/20 text-foreground',
  PREMIUM: 'bg-violet-600 text-violet-100',
  VIP: 'bg-violet-500 text-violet-950',
};

const TIER_ICONS: Record<string, React.ReactNode> = {
  BASIC: <Shield className="h-4 w-4" />,
  PREMIUM: <Crown className="h-4 w-4" />,
  VIP: <Crown className="h-4 w-4 text-violet-400" />,
};

/**
 * LOAR platform plan (Starter/Plus/Ultra/Business). Shows the current plan
 * with a billing link, or the plans on offer with a path to /pricing —
 * this page used to list only fan subscriptions to universes.
 */
type PlanTier = {
  id: string;
  name: string;
  monthlyPriceUsd: number;
  monthlyCredits: number;
  popular?: boolean;
};

function LoarPlanSection() {
  const { data: tiers } = useQuery({
    queryKey: ['subscription-tiers'],
    queryFn: () => trpcClient.platformSubscriptions.getTiers.query(),
    staleTime: 60_000,
  });
  const { data: mySub, isLoading } = useQuery({
    queryKey: ['my-subscription'],
    queryFn: () => trpcClient.platformSubscriptions.getMySubscription.query(),
  });
  const portal = useMutation({
    mutationFn: () =>
      trpcClient.platformSubscriptions.createPortalSession.mutate({
        returnUrl: `${window.location.origin}/subscriptions`,
      }),
    onSuccess: (data) => {
      if (data.url) window.location.href = data.url;
      else toast.error('Stripe did not return a billing portal URL');
    },
    onError: (err: Error) => toast.error(err.message || 'Could not open billing'),
  });

  const list = (tiers ?? []) as PlanTier[];
  const sub = mySub as any;
  const status = sub?.status as string | undefined;
  const live =
    status === 'active' || status === 'trialing' || status === 'past_due' || status === 'unpaid';
  const current = live ? list.find((t) => t.id === sub?.tierId) : undefined;

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold text-foreground">Your LOAR plan</h2>
      {isLoading ? (
        <div className="h-24 rounded-xl bg-muted animate-pulse" />
      ) : live ? (
        <Card className="bg-muted border-primary/40">
          <CardContent className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Crown className="h-4 w-4 text-primary" />
                <span className="font-semibold text-foreground">
                  {current?.name ?? sub?.tierName ?? sub?.tierId}
                </span>
                <Badge className="bg-emerald-600/80 text-emerald-100 border-transparent">
                  {status === 'trialing' ? 'Trial' : status === 'active' ? 'Active' : 'Payment due'}
                </Badge>
              </div>
              {current && (
                <p className="text-sm text-muted-foreground mt-1">
                  {current.monthlyCredits.toLocaleString()} credits/month
                  {sub?.cancelAtPeriodEnd ? ' · ends at period end' : ''}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              {sub?.stripeSubscriptionId && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={portal.isPending}
                  onClick={() => portal.mutate()}
                >
                  {portal.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Manage billing
                </Button>
              )}
              <Button size="sm" asChild>
                <Link to="/pricing">Change plan</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card className="bg-muted border-border">
          <CardContent className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold text-foreground">You&apos;re on the free plan</p>
                <p className="text-sm text-muted-foreground">
                  Plans add monthly credits and remove the universe limit. Cancel anytime.
                </p>
              </div>
              <Button size="sm" asChild>
                <Link to="/pricing">
                  See plans
                  <ArrowRight className="h-4 w-4 ml-1" />
                </Link>
              </Button>
            </div>
            {list.length > 0 && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {list.map((t) => (
                  <Link
                    key={t.id}
                    to="/pricing"
                    className={`rounded-lg border p-3 transition-colors hover:border-primary/60 ${
                      t.popular
                        ? 'border-primary/50 bg-background'
                        : 'border-border bg-background/60'
                    }`}
                  >
                    <div className="text-sm font-semibold text-foreground">{t.name}</div>
                    <div className="text-xl font-bold text-foreground">
                      ${t.monthlyPriceUsd}
                      <span className="text-xs font-normal text-muted-foreground">/mo</span>
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-1">
                      <Zap className="h-3 w-3" />
                      {t.monthlyCredits.toLocaleString()} credits/mo
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}

function SubscriptionsPage() {
  const { isAuthenticated, sessionReady } = useWalletAuth();
  const { data: subscriptions, isLoading } = useMySubscriptions();
  const qc = useQueryClient();

  const cancelMutation = useMutation({
    mutationFn: async (universeId: string) => {
      // WEB-6: cancellation is destructive — require the cookie to be
      // server-confirmed before acting on localStorage-derived auth state.
      if (!sessionReady) throw new Error('Session still validating, please retry');
      return trpcClient.subscriptions.cancel.mutate({ universeId });
    },
    onSuccess: () => {
      toast.success('Subscription cancelled successfully.');
      qc.invalidateQueries({ queryKey: ['my-subs'] });
    },
    onError: (err: Error) => {
      toast.error(err.message || 'Failed to cancel subscription.');
    },
  });

  function handleCancel(universeId: string, universeName: string) {
    const confirmed = window.confirm(
      `Are you sure you want to cancel your subscription to "${universeName}"? This action cannot be undone.`
    );
    if (confirmed) {
      cancelMutation.mutate(universeId);
    }
  }

  // ── Auth guard ──
  if (!isAuthenticated || !sessionReady) {
    return (
      <SignInPrompt variant="page" icon={CreditCard} title="Sign in to manage subscriptions" />
    );
  }

  return (
    <div className="container mx-auto px-4 py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <CreditCard className="h-6 w-6 text-violet-400" />
        <h1 className="text-2xl font-bold text-foreground">My Subscriptions</h1>
      </div>

      <LoarPlanSection />

      <h2 className="text-lg font-semibold text-foreground pt-2">Universe subscriptions</h2>

      {/* Loading skeletons */}
      {isLoading && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="bg-muted border-border animate-pulse">
              <CardHeader>
                <div className="h-5 w-32 bg-foreground/10 rounded" />
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="h-4 w-24 bg-foreground/10 rounded" />
                <div className="h-4 w-40 bg-foreground/10 rounded" />
                <div className="h-9 w-full bg-foreground/10 rounded" />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Empty state */}
      {!isLoading && (!subscriptions || subscriptions.length === 0) && (
        <div className="text-center py-10">
          <CreditCard className="mx-auto h-12 w-12 text-muted-foreground/70 mb-4" />
          <h2 className="text-lg font-semibold text-foreground/80 mb-1">
            No universe subscriptions
          </h2>
          <p className="text-muted-foreground text-sm">
            Browse universes and subscribe to unlock premium content.
          </p>
        </div>
      )}

      {/* Subscription list */}
      {!isLoading && subscriptions && subscriptions.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {subscriptions.map((sub: any) => {
            const tier = (sub.tier || 'BASIC').toUpperCase();
            const isActive = sub.status === 'active';
            const expiryDate = sub.expiresAt
              ? new Date(sub.expiresAt).toLocaleDateString('en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : 'N/A';

            return (
              <Card
                key={sub.id}
                className="bg-muted border-border hover:border-violet-600/40 transition-colors"
              >
                <CardHeader>
                  <CardTitle className="flex items-center justify-between text-foreground">
                    <span className="truncate text-base">
                      {sub.universeName || sub.universeAddress}
                    </span>
                    {TIER_ICONS[tier]}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* Tier badge */}
                  <div className="flex items-center gap-2">
                    <Badge className={TIER_COLORS[tier] || TIER_COLORS.BASIC}>{tier}</Badge>
                    <Badge
                      variant={isActive ? 'default' : 'destructive'}
                      className={
                        isActive
                          ? 'bg-emerald-600/80 text-emerald-100 border-transparent'
                          : undefined
                      }
                    >
                      {isActive ? 'Active' : 'Expired'}
                    </Badge>
                  </div>

                  {/* Expiry */}
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Calendar className="h-4 w-4" />
                    <span>
                      {isActive ? 'Renews' : 'Expired'} {expiryDate}
                    </span>
                  </div>

                  {/* Cancel button */}
                  {isActive && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full border-muted-foreground/30 text-foreground/80 hover:bg-red-900/30 hover:border-red-700 hover:text-red-300"
                      disabled={cancelMutation.isPending}
                      onClick={() =>
                        handleCancel(
                          sub.universeAddress || sub.id,
                          sub.universeName || sub.universeAddress
                        )
                      }
                    >
                      {cancelMutation.isPending ? (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      ) : (
                        <XCircle className="h-4 w-4 mr-2" />
                      )}
                      Cancel Subscription
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
