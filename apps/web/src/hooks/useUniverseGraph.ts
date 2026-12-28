/** Loads a universe's timeline nodes and maps them to the graph the canvas and player read. */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';
import { normalizeUniverseId } from '@/lib/utils';
import { buildGraphData } from './universeGraphData';

export const universeGraphKey = (universeId: string) =>
  ['offChainNodes', normalizeUniverseId(universeId)] as const;

export function useUniverseGraph(universeId: string) {
  // The server matches ids exactly and stores `0x…` ids in lower case, so a
  // mixed-case id from the URL would find no nodes.
  const id = normalizeUniverseId(universeId);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: universeGraphKey(universeId),
    queryFn: () => trpcClient.offChainNodes.list.query({ universeId: id }),
    enabled: !!universeId,
    staleTime: 30_000,
  });
  const graphData = useMemo(() => buildGraphData(data?.nodes as any[] | undefined), [data]);

  return { graphData, isLoading, isError, error, refetch };
}
