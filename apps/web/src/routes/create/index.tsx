/**
 * Create — one prompt window for everything.
 *
 * Higgsfield-style generation console: a single prompt drives image, video,
 * voice, audio, 3D, and world-entity (person / place / faction / lore …)
 * generation, with a picker for which wiki (universe) the output publishes
 * into. The old grid-of-cards hub is gone; the detailed entity forms live on
 * at `/create/$kind` and are linked from each result. "Your Universes" now
 * lives on the Studio tab.
 */
import { createFileRoute, useSearch } from '@tanstack/react-router';
import { z } from 'zod';
import { GenerateConsole } from '@/components/sandbox/GenerateConsole';
import { useWalletAuth } from '@/lib/wallet-auth';
import { pageHead } from '@/lib/page-head';

function CreateHub() {
  const {
    universe: universeAddress,
    mode: initialMode,
    image: initialImageUrl,
    prompt: initialPrompt,
    model: initialModelId,
    remixOf: initialRemixOf,
  } = useSearch({ from: '/create/' });
  const { address } = useWalletAuth();

  return (
    // keyed by wallet so per-user persisted queue state re-initialises on account switch
    <GenerateConsole
      key={address ?? 'anon'}
      variant="console"
      enableWorldKinds
      initialUniverse={universeAddress}
      initialMode={initialMode}
      initialImageUrl={initialImageUrl}
      initialPrompt={initialPrompt}
      initialModelId={initialModelId}
      initialRemixOf={initialRemixOf}
    />
  );
}

const createHubSearchSchema = z.object({
  universe: z.string().optional(),
  /** Deep links from the set builder: open video mode with a shot as the start frame. */
  mode: z.enum(['image', 'video']).optional(),
  image: z.string().url().optional(),
  prompt: z.string().max(2000).optional(),
  /** Registry model id to preselect (Remix from /lineage). */
  model: z.string().max(120).optional(),
  /** Lineage id of the asset being remixed — links the result under it. */
  remixOf: z.string().max(128).optional(),
});

export const Route = createFileRoute('/create/')({
  head: () =>
    pageHead(
      'Create',
      'Make images, video, voice, music and 3D from one prompt, and publish them into a universe.'
    ),
  component: CreateHub,
  validateSearch: createHubSearchSchema,
});
