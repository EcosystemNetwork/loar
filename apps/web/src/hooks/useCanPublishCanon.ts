/**
 * Whether the connected wallet may publish canon in a universe: its admin, or
 * an active team member with the `admin` or `moderator` role. UI gate only;
 * mirrors `canPublishCanon` on the server, which enforces it.
 */
import { useQuery } from '@tanstack/react-query';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { useWalletAccount } from '@/hooks/useWalletAccount';
import { trpcClient } from '@/utils/trpc';

export function useCanPublishCanon(universeId: string | undefined): boolean {
  const { address } = useWalletAccount();
  const { isAdmin, isLoading } = useIsUniverseAdmin(universeId);
  const { data } = useQuery({
    queryKey: ['universe-membership', universeId, address],
    queryFn: () => trpcClient.universeTeam.isMember.query({ universeId: universeId! }),
    enabled: !!universeId && !!address && !isLoading && !isAdmin,
    staleTime: 30_000,
    retry: false,
    meta: { silent: true },
  });
  const role = (data?.membership as { role?: string } | null | undefined)?.role;
  return isAdmin || role === 'admin' || role === 'moderator';
}
