/**
 * Which Cartesia voice features the admin has turned on (/admin/ops).
 * Everything reads as off while loading or on error: these are opt-in extras,
 * and the server refuses them anyway while they're off.
 */
import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';

export type CartesiaFeatures = Awaited<
  ReturnType<typeof trpcClient.credits.getFeatureFlags.query>
>['cartesia'];

const ALL_OFF: CartesiaFeatures = {
  voices: false,
  sceneVoices: false,
  delivery: false,
  cloning: false,
  accents: false,
  dubbing: false,
  pronunciation: false,
  characterChat: false,
  captions: false,
  repair: false,
};

export function useCartesiaFeatures(): CartesiaFeatures {
  // Same query as useFeatureFlags, so both share one request.
  const { data } = useQuery({
    queryKey: ['feature-flags'],
    queryFn: () => trpcClient.credits.getFeatureFlags.query(),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  return data?.cartesia ?? ALL_OFF;
}
