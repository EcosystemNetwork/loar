/**
 * Whether the signed-in user owns a universe, as the server sees it
 * (`universes.adminInfo`).
 */
import { useQuery } from '@tanstack/react-query';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpc } from '@/utils/trpc';

export interface UniverseAdminInfo {
  /** Whether the signed-in user has admin access */
  isAdmin: boolean;
  /** The owner's account ID */
  adminAddress: string | undefined;
  /** Loading state */
  isLoading: boolean;
  /** True when the admin lookup itself failed — caller should not bounce the
   *  user out of admin UI in that case (could be a network failure, not
   *  a real permission denial). */
  isError: boolean;
}

export function useIsUniverseAdmin(universeAddress: string | undefined): UniverseAdminInfo {
  const { address: connectedAddress } = useWalletAuth();

  const { data, isLoading, isError } = useQuery(
    trpc.universes.adminInfo.queryOptions(
      {
        universeId: universeAddress ?? '0x',
        address: connectedAddress,
      },
      {
        enabled: !!universeAddress,
        staleTime: 30_000,
        retry: 2,
      }
    )
  );

  return {
    isAdmin: data?.isAdmin ?? false,
    adminAddress: data?.adminAddress,
    isLoading,
    isError,
  };
}
