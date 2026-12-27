/**
 * Hooks for canon submissions, credits, universe memberships and stats.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';

// ---- Canon Marketplace ----

export function useCanonSubmissions(
  universeId: string,
  status: 'VOTING' | 'ACCEPTED' | 'REJECTED' | 'ALL' = 'ALL'
) {
  return useQuery({
    queryKey: ['canon-submissions', universeId, status],
    queryFn: () => trpcClient.marketplace.getByUniverse.query({ universeId, status }),
    enabled: !!universeId,
  });
}

export function useSubmitCanon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.marketplace.submit.mutate>[0]) =>
      trpcClient.marketplace.submit.mutate(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['canon-submissions'] }),
  });
}

export function useVoteCanon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.marketplace.vote.mutate>[0]) =>
      trpcClient.marketplace.vote.mutate(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['canon-submissions'] }),
  });
}

export function useCanon(universeId: string) {
  return useQuery({
    queryKey: ['canon', universeId],
    queryFn: () => trpcClient.marketplace.getCanon.query({ universeId }),
    enabled: !!universeId,
  });
}

export function useFinalizeCanon() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.marketplace.finalize.mutate>[0]) =>
      trpcClient.marketplace.finalize.mutate(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['canon-submissions'] });
      qc.invalidateQueries({ queryKey: ['canon'] });
    },
  });
}

// ---- Credits ----

export function useCreditBalance() {
  const { isAuthenticated } = useWalletAuth();
  return useQuery({
    queryKey: ['credit-balance'],
    queryFn: () => trpcClient.credits.getBalance.query(),
    enabled: isAuthenticated,
  });
}

export function useCreditHistory(limit = 20) {
  return useQuery({
    queryKey: ['credit-history', limit],
    queryFn: () => trpcClient.credits.getHistory.query({ limit }),
  });
}

// ---- Subscriptions ----

export function useSubscriptionTiers(universeId: string) {
  return useQuery({
    queryKey: ['sub-tiers', universeId],
    queryFn: () => trpcClient.subscriptions.getTiers.query({ universeId }),
    enabled: !!universeId,
  });
}

export function useMySubscriptions() {
  // protectedProcedure — don't fire (and 401) for signed-out visitors.
  const { isAuthenticated, sessionReady } = useWalletAuth();
  return useQuery({
    queryKey: ['my-subs'],
    queryFn: () => trpcClient.subscriptions.mySubscriptions.query(),
    enabled: sessionReady && isAuthenticated,
  });
}

// ---- Ads ----

// ---- Ad Seeds (Seed Dance) ----

export function useUniversesMetricsBatch(universeIds: string[]) {
  const ids = [...universeIds].sort();
  return useQuery({
    queryKey: ['universe-metrics-batch', ids],
    queryFn: () => trpcClient.analytics.getUniversesMetricsBatch.query({ universeIds: ids }),
    enabled: ids.length > 0,
    staleTime: 60_000,
  });
}

export function useTrending(limit = 10) {
  return useQuery({
    queryKey: ['trending', limit],
    queryFn: () => trpcClient.analytics.getTrending.query({ limit }),
  });
}

export function usePlatformStats() {
  return useQuery({
    queryKey: ['platform-stats'],
    queryFn: () => trpcClient.analytics.getPlatformStats.query(),
  });
}
