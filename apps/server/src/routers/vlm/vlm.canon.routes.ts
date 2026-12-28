/**
 * vlm.canon — consistency check against the universe bible.
 * Runs synchronously (uses gemini-2.5-flash, typically a few seconds).
 */

import { z } from 'zod';
import { router, protectedProcedure, publicProcedure } from '../../lib/trpc';
import { db, firebaseAvailable } from '../../lib/firebase';
import { runCanonCheck } from '../../services/vlm';
import { loadReadableExtraction } from '../../lib/vlm-access';
import { onlyReadable } from '../../lib/universe-access';

export const vlmCanonRouter = router({
  check: protectedProcedure
    .input(
      z.object({
        extractionId: z.string(),
        universeAddress: z.string(),
        targetId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!firebaseAvailable) throw new Error('Storage unavailable');
      const extraction = (await loadReadableExtraction(input.extractionId, ctx.user)) as any;
      const result = await runCanonCheck({
        extraction,
        universeAddress: input.universeAddress,
        targetId: input.targetId,
      });
      return result;
    }),

  getConflicts: publicProcedure
    .input(z.object({ targetId: z.string(), limit: z.number().min(1).max(20).default(5) }))
    .query(async ({ input, ctx }) => {
      if (!firebaseAvailable) return [];
      const snap = await db
        .collection('canonConflicts')
        .where('targetId', '==', input.targetId)
        .orderBy('checkedAt', 'desc')
        .limit(input.limit)
        .get();
      return onlyReadable(
        snap.docs.map(
          (d) => ({ id: d.id, ...d.data() }) as { id: string; universeAddress?: string }
        ),
        (d) => d.universeAddress,
        ctx.user
      );
    }),
});
