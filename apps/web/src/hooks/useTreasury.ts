/**
 * Treasury hooks — connects frontend to universeTreasury tRPC endpoints
 */
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';

// ---- Pool Balance ----

export function usePoolBalance(universeId: string) {
  return useQuery({
    queryKey: ['treasury-pool', universeId],
    queryFn: () => trpcClient.universeTreasury.getPoolBalance.query({ universeId }),
    enabled: !!universeId,
  });
}

// ---- Pool History ----

export function usePoolHistory(universeId: string, limit = 50) {
  return useQuery({
    queryKey: ['treasury-history', universeId, limit],
    queryFn: () => trpcClient.universeTreasury.getPoolHistory.query({ universeId, limit }),
    enabled: !!universeId,
  });
}

// ---- My Allowance (member's own budget visibility) ----

export function useMyAllowance(universeId: string) {
  return useQuery({
    queryKey: ['my-allowance', universeId],
    queryFn: async () => {
      const result = await trpcClient.universeTeam.isMember.query({ universeId });
      if (!result.isMember || !result.membership) return null;
      const m = result.membership as Record<string, any>;
      return {
        monthlyAllowance: (m.monthlyAllowance as number) || 0,
        creditsUsedThisMonth: (m.creditsUsedThisMonth as number) || 0,
        remaining:
          m.monthlyAllowance > 0
            ? Math.max(0, m.monthlyAllowance - (m.creditsUsedThisMonth || 0))
            : null, // null = unlimited
      };
    },
    enabled: !!universeId,
  });
}

// ---- Team Members (for allocation dropdown) ----

export function useTeamMembers(universeId: string) {
  return useQuery({
    queryKey: ['team-members', universeId],
    queryFn: () => trpcClient.universeTeam.getMembers.query({ universeId }),
    enabled: !!universeId,
  });
}
