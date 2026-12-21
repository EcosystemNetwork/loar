/**
 * /governance/:universeId page: a universe's DAO. Voting power,
 * delegation, the proposal list, and creating new proposals.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { useQuery } from '@tanstack/react-query';
import { useUniverseGovernor } from '@/hooks/useUniverseGovernor';
import { trpc } from '@/utils/trpc';
import { ProposalList } from '@/components/governance/ProposalList';
import { ProposalCreateDialog } from '@/components/governance/ProposalCreateDialog';
import { VotingPowerCard } from '@/components/governance/VotingPowerCard';
import { DelegationPanel } from '@/components/governance/DelegationPanel';
import { TokenGateManager } from '@/components/governance/TokenGateManager';
import { TokenGateGuard } from '@/components/governance/TokenGateGuard';

export const Route = createFileRoute('/governance/$universeId')({
  component: GovernancePage,
});

function GovernancePage() {
  const { universeId } = Route.useParams();
  const { address, isAuthenticated } = useWalletAuth();
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [stateFilter, setStateFilter] = useState<string | undefined>(undefined);

  const { data: universeData } = useQuery(trpc.universes.get.queryOptions({ id: universeId }));
  const creatorAddress = (universeData?.data as any)?.creator as string | undefined;

  const validStates = [
    'Pending',
    'Active',
    'Canceled',
    'Defeated',
    'Succeeded',
    'Queued',
    'Expired',
    'Executed',
  ] as const;
  type ProposalState = (typeof validStates)[number];
  const mappedState =
    stateFilter && validStates.includes(stateFilter as ProposalState)
      ? (stateFilter as ProposalState)
      : undefined;

  const {
    data: proposals,
    isLoading,
    isError,
    error,
  } = useQuery(
    trpc.governance.listProposals.queryOptions({
      universeId,
      state: mappedState,
      limit: 20,
    })
  );

  const filters = ['All', 'Active', 'Pending', 'Succeeded', 'Defeated', 'Executed'] as const;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-6xl mx-auto px-4 py-6 sm:py-8 pb-bottom-nav md:pb-12">
        {/* Header */}
        <div className="flex items-start sm:items-center justify-between gap-3 mb-6 sm:mb-8 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-bold">Governance</h1>
            <p className="text-muted-foreground mt-1 text-sm sm:text-base">
              Propose and vote on changes to Universe #{universeId}
            </p>
          </div>
          {isAuthenticated && (
            <button
              onClick={() => setShowCreateDialog(true)}
              className="px-3 sm:px-4 py-2 bg-primary hover:bg-primary/90 rounded-lg font-medium transition-colors text-sm sm:text-base shrink-0"
            >
              <span className="sm:hidden">+ Propose</span>
              <span className="hidden sm:inline">New Proposal</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main content */}
          <TokenGateGuard universeId={universeId} target="governance">
            <div className="lg:col-span-2 space-y-6">
              {/* Filter tabs */}
              <div className="flex gap-2 overflow-x-auto pb-2">
                {filters.map((filter) => (
                  <button
                    key={filter}
                    onClick={() => setStateFilter(filter === 'All' ? undefined : filter)}
                    className={`px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                      (filter === 'All' && !stateFilter) || stateFilter === filter
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {filter}
                  </button>
                ))}
              </div>

              {/* Proposals */}
              {isError ? (
                <div className="bg-red-900/20 border border-red-800 rounded-xl p-6 text-center">
                  <p className="text-red-400">{error?.message || 'Failed to load proposals'}</p>
                </div>
              ) : isLoading ? (
                <div className="space-y-4">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="bg-card rounded-xl p-6 animate-pulse">
                      <div className="h-5 bg-muted rounded w-3/4 mb-3" />
                      <div className="h-4 bg-muted rounded w-1/2" />
                    </div>
                  ))}
                </div>
              ) : proposals?.proposals.length === 0 ? (
                <div className="bg-card rounded-xl p-12 text-center">
                  <p className="text-muted-foreground text-lg">No proposals yet</p>
                  <p className="text-muted-foreground mt-2">
                    Be the first to create a governance proposal
                  </p>
                </div>
              ) : (
                <ProposalList
                  proposals={(proposals?.proposals || []) as any}
                  universeId={universeId}
                />
              )}
            </div>
          </TokenGateGuard>

          {/* Sidebar */}
          <div className="space-y-6">
            <VotingPowerCard universeId={universeId} />
            <DelegationPanel universeId={universeId} />
            <TokenGateManager universeId={universeId} creatorAddress={creatorAddress} />
          </div>
        </div>
      </div>

      {showCreateDialog && (
        <ProposalCreateDialog universeId={universeId} onClose={() => setShowCreateDialog(false)} />
      )}
    </div>
  );
}
