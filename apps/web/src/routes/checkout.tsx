/**
 * Checkout: buy a listing with credits, or join a universe for free.
 *
 * `listingId` is a listing ID, or `sub:<universeId>:<tier>` for a membership.
 */
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, CheckCircle, Coins, Loader2, Package } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useListing } from '@/hooks/useListings';
import { useSubscriptionTiers } from '@/hooks/useRevenue';
import { useWalletAuth, awaitSessionValidation } from '@/lib/wallet-auth';
import { formatListingPrice, listingCost, productTypeLabel } from '@/lib/listings';
import { trpcClient } from '@/utils/trpc';

type Tier = 'FREE' | 'BASIC' | 'PREMIUM' | 'VIP';

export const Route = createFileRoute('/checkout')({
  validateSearch: z.object({ listingId: z.string().optional() }),
  // Wait until the server confirms the session: this page spends credits.
  beforeLoad: async ({ context, location }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: location.href } });
    }
    await awaitSessionValidation();
  },
  component: CheckoutPage,
});

function CheckoutPage() {
  const navigate = useNavigate();
  const { listingId = '' } = Route.useSearch();
  const { isAuthenticated, isAuthenticating, sessionReady } = useWalletAuth();
  const [processing, setProcessing] = useState(false);

  const isMembership = listingId.startsWith('sub:');
  const [, universeId = '', tierName = ''] = isMembership ? listingId.split(':') : [];

  const listingQuery = useListing(isMembership ? '' : listingId);
  const tiersQuery = useSubscriptionTiers(universeId);

  if (
    isAuthenticating ||
    !sessionReady ||
    (isMembership ? tiersQuery.isLoading : listingQuery.isLoading)
  ) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!isAuthenticated) return null;

  const listing = listingQuery.data as any;
  const tier = ((tiersQuery.data as any[] | undefined) ?? []).find((t) => t.tier === tierName);
  const found = isMembership ? !!tier : !!listing;

  if (!found) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 px-4">
        <Package className="w-12 h-12 text-muted-foreground opacity-30" />
        <p className="text-muted-foreground">This item is no longer available</p>
        <Button asChild variant="outline">
          <Link to="/market">Back to Market</Link>
        </Button>
      </div>
    );
  }

  const title = isMembership ? `${tierName.toLowerCase()} membership` : listing.title;
  const typeLabel = isMembership ? 'Membership' : productTypeLabel(listing.productType);
  const price = isMembership ? tier.pricePerMonth : listing.price;
  const currency = isMembership ? null : listing.currency;
  const cost = listingCost(price, currency);
  const priceLabel = formatListingPrice(price, currency);

  async function handleConfirm() {
    setProcessing(true);
    try {
      if (isMembership) {
        await trpcClient.subscriptions.subscribe.mutate({
          universeId,
          tier: tierName as Tier,
          months: 1,
        });
        toast.success("You're a member of this universe");
        navigate({ to: '/universe/$id', params: { id: universeId } });
        return;
      }
      const result = await trpcClient.listings.purchase.mutate({ listingId, quantity: 1 });
      navigate({ to: '/order/$id', params: { id: result.orderId } });
    } catch (e: any) {
      toast.error(e?.message ?? 'Purchase failed');
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <div className="sticky top-0 z-10 bg-background border-b px-4 py-3 flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => history.back()}
          aria-label="Go back"
        >
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <h1 className="font-bold">Checkout</h1>
      </div>

      <div className="flex-1 max-w-lg mx-auto w-full px-4 py-6 space-y-4">
        <Card>
          <CardContent className="p-4 space-y-3">
            <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wide">
              Order Summary
            </h2>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium first-letter:uppercase">{title}</p>
                <Badge variant="secondary" className="mt-1 text-xs">
                  {typeLabel}
                </Badge>
              </div>
              <p className="font-bold text-lg text-primary shrink-0">{priceLabel}</p>
            </div>
          </CardContent>
        </Card>

        {cost.kind === 'credits' && (
          <Card>
            <CardContent className="p-4 flex items-center gap-3">
              <Coins className="w-5 h-5 text-primary" />
              <p className="text-sm">
                Paid from your credit balance.{' '}
                <Link to="/credits" className="text-primary underline underline-offset-2">
                  Check your credits
                </Link>
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      <div className="sticky bottom-0 bg-background border-t px-4 py-4 safe-area-bottom">
        <div className="max-w-lg mx-auto">
          <Button
            size="lg"
            className="w-full"
            onClick={handleConfirm}
            disabled={processing || cost.kind === 'unavailable'}
          >
            {processing ? (
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
            ) : (
              <CheckCircle className="w-4 h-4 mr-2" />
            )}
            {cost.kind === 'free'
              ? isMembership
                ? 'Join for free'
                : 'Claim for free'
              : cost.kind === 'credits'
                ? `Pay ${priceLabel}`
                : 'Not available'}
          </Button>
        </div>
      </div>
    </div>
  );
}
