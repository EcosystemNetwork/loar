/**
 * Credits: balance, history and purchase. Hybrid billing: models run free on
 * your own provider keys; without a key (when the server has credits on) they
 * run on LOAR's key and cost credits. Buying is off until a payment provider is connected.
 */
import { pageHead } from '@/lib/page-head';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Zap, TrendingUp, TrendingDown, Gift, Coins, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useState } from 'react';
import { CreditStore } from '@/components/CreditStore';
import { useCreditBalance, useCreditHistory } from '@/hooks/useRevenue';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { useQuery } from '@tanstack/react-query';
import { SignInPrompt } from '@/components/SignInPrompt';

export const Route = createFileRoute('/credits')({
  head: () => pageHead('Credits', 'Your LOAR credit balance and history.'),
  component: CreditsPage,
});

const TYPE_META: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  purchase: {
    label: 'Purchase',
    icon: <Coins className="w-3.5 h-3.5" />,
    color: 'text-green-400',
  },
  spend: {
    label: 'Spent',
    icon: <TrendingDown className="w-3.5 h-3.5" />,
    color: 'text-red-400',
  },
  refund: {
    label: 'Refund',
    icon: <Undo2 className="w-3.5 h-3.5" />,
    color: 'text-green-400',
  },
  grant: {
    label: 'Grant',
    icon: <Gift className="w-3.5 h-3.5" />,
    color: 'text-violet-400',
  },
};

function CreditsPage() {
  const navigate = useNavigate();
  const { isAuthenticated } = useWalletAuth();
  const [showStore, setShowStore] = useState(false);
  const { purchaseEnabled, creditsEnabled } = useFeatureFlags();

  const { data: balance, isLoading: balanceLoading } = useCreditBalance();
  const { data: txHistory, isLoading: historyLoading } = useCreditHistory(30);
  const { data: costs, isLoading: costsLoading } = useQuery({
    queryKey: ['generation-costs'],
    queryFn: () => trpcClient.credits.getCosts.query(),
  });

  const credits = balance?.balance ?? 0;

  return (
    <div className="bg-background flex flex-col">
      {/* Header */}
      <div className="bg-background border-b px-4 py-3 flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => navigate({ to: '/dashboard' })}
        >
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <h1 className="font-bold flex items-center gap-2">
          <Zap className="w-4 h-4 text-primary" />
          Credits
        </h1>
        {!showStore && (
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link to="/pricing">Plans</Link>
            </Button>
            {purchaseEnabled && (
              <Button size="sm" onClick={() => setShowStore(true)}>
                Buy Credits
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 max-w-2xl mx-auto w-full px-4 py-6 space-y-5">
        {showStore ? (
          <Card className="bg-background border-border">
            <CardContent className="p-6">
              <CreditStore onClose={() => setShowStore(false)} />
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Balance card */}
            <Card className="relative overflow-hidden">
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_0%_0%,color-mix(in_oklch,var(--primary)_14%,transparent),transparent_60%)]"
              />
              <CardContent className="relative p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[11px] font-semibold text-primary uppercase tracking-[0.2em] mb-2">
                      Available credits
                    </p>
                    {balanceLoading ? (
                      <div className="h-10 w-24 bg-muted animate-pulse rounded" />
                    ) : (
                      <p className="font-display text-5xl font-semibold tabular-nums text-foreground">
                        {credits.toLocaleString()}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-2 max-w-sm">
                      {creditsEnabled
                        ? 'Models run free on your own API keys. Without a key, they run on LOAR’s key and use credits. Failed jobs are refunded; cancelled jobs are not.'
                        : 'Credits are not in use yet. For now, generation runs on your own API keys.'}{' '}
                      {purchaseEnabled && (
                        <Link to="/pricing" className="text-primary hover:underline">
                          Get monthly credits with a plan
                        </Link>
                      )}
                    </p>
                  </div>
                  <div className="text-right space-y-1 text-xs text-muted-foreground">
                    {balance && (
                      <>
                        <p>
                          Purchased:{' '}
                          <span className="text-foreground">
                            {balance.totalPurchased?.toLocaleString() ?? 0}
                          </span>
                        </p>
                        <p>
                          Spent:{' '}
                          <span className="text-foreground">
                            {balance.totalSpent?.toLocaleString() ?? 0}
                          </span>
                        </p>
                        {(balance.totalBonusReceived ?? 0) > 0 && (
                          <p>
                            Bonus:{' '}
                            <span className="text-primary">
                              {balance.totalBonusReceived?.toLocaleString()}
                            </span>
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Generation costs reference. Hidden while credits are off: nothing is charged. */}
            {creditsEnabled && (
              <Card>
                <CardHeader className="pb-2 pt-4 px-5">
                  <CardTitle className="text-sm">Generation Costs</CardTitle>
                </CardHeader>
                <CardContent className="px-5 pb-4">
                  {costsLoading ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {[...Array(6)].map((_, i) => (
                        <div key={i} className="h-9 bg-muted animate-pulse rounded-md" />
                      ))}
                    </div>
                  ) : costs ? (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {Object.entries(costs).map(([key, value]) => (
                        <div
                          key={key}
                          className="flex items-center justify-between bg-muted/40 rounded-md px-3 py-2"
                        >
                          <span className="text-xs text-muted-foreground capitalize">
                            {key.replace(/_/g, ' ')}
                          </span>
                          <Badge variant="outline" className="text-xs ml-2 shrink-0">
                            {value as number} credits
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-2">
                      Could not load costs
                    </p>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Transaction history */}
            <Card>
              <CardHeader className="pb-2 pt-4 px-5">
                <CardTitle className="text-sm flex items-center gap-2">
                  <TrendingUp className="w-4 h-4" />
                  Transaction History
                </CardTitle>
              </CardHeader>
              <CardContent className="px-5 pb-4">
                {!isAuthenticated ? (
                  <SignInPrompt variant="inline" title="Sign in to see your history" />
                ) : historyLoading ? (
                  <div className="space-y-2">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className="h-10 bg-muted animate-pulse rounded" />
                    ))}
                  </div>
                ) : !txHistory || txHistory.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    No transactions yet
                  </p>
                ) : (
                  <div className="space-y-2">
                    {(txHistory as any[]).map((tx) => {
                      const meta = TYPE_META[tx.type] ?? TYPE_META.spend;
                      const isPositive = tx.type !== 'spend';
                      const totalCredits = (tx.credits ?? 0) + (tx.bonusCredits ?? 0);
                      return (
                        <div
                          key={tx.id}
                          className="flex items-center justify-between py-2 border-b border-border/40 last:border-0"
                        >
                          <div className="flex items-center gap-2.5">
                            <span className={meta.color}>{meta.icon}</span>
                            <div>
                              <p className="text-sm font-medium">
                                {meta.label}
                                {tx.paymentMethod && (
                                  <span className="text-xs text-muted-foreground ml-1.5">
                                    via {tx.paymentMethod}
                                  </span>
                                )}
                              </p>
                              {tx.reason && (
                                <p className="text-xs text-muted-foreground truncate max-w-[180px]">
                                  {tx.reason}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <p
                              className={`text-sm font-bold ${isPositive ? 'text-green-400' : 'text-red-400'}`}
                            >
                              {isPositive ? '+' : '-'}
                              {totalCredits.toLocaleString()} credits
                            </p>
                            {tx.createdAt && (
                              <p className="text-[10px] text-muted-foreground">
                                {new Date(tx.createdAt).toLocaleDateString()}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
