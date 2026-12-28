/**
 * vlm.search — multimodal search over scene tags, captions, and (optional) embeddings.
 * Public read — canon-aware search is a discovery feature.
 */

import { z } from 'zod';
import { router, publicProcedure } from '../../lib/trpc';
import { searchScenes } from '../../services/vlm';
import { canViewContentId, readableUniverse } from '../../lib/universe-access';

export const vlmSearchRouter = router({
  query: publicProcedure
    .input(
      z.object({
        q: z.string().min(1).max(500),
        universeAddress: z.string().nullish(),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .use(readableUniverse('universeAddress'))
    .query(async ({ input, ctx }) => {
      const hits = await searchScenes({
        query: input.q,
        universeAddress: input.universeAddress ?? null,
        limit: 100,
      });
      const ids = [...new Set(hits.map((h) => h.contentId))];
      const visible = await Promise.all(ids.map((id) => canViewContentId(id, ctx.user)));
      const allowed = new Set(ids.filter((_, i) => visible[i]));
      return hits.filter((h) => allowed.has(h.contentId)).slice(0, input.limit);
    }),
});
