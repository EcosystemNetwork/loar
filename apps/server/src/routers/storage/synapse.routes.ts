/**
 * Synapse Router — direct Filecoin Synapse operations.
 * Extracted from the root appRouter inline definition.
 */
import { TRPCError } from '@trpc/server';
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import { z } from 'zod';
import { getSynapseService } from '../../services/synapse';
import { getStorageManager } from '../../services/storage';
import { wrapError } from '../../lib/errors';

async function assertOwnsPiece(contentHash: string, pieceCid: string, uid: string): Promise<void> {
  const manifest = await getStorageManager().getManifest(contentHash);
  const owns = !!manifest?.ownerIds?.includes(uid);
  const listed = !!manifest?.uploads?.some((upload) => upload.contentId === pieceCid);
  if (!owns || !listed) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the file owner' });
  }
}

export const synapseRouter = router({
  /** Upload a file from URL to Filecoin via Synapse. */
  uploadFromUrl: protectedProcedure
    .use(requirePermission('generation.create'))
    .input(z.object({ url: z.string().min(1, 'URL is required') }))
    .mutation(async ({ input, ctx }) => {
      try {
        const service = await getSynapseService();
        return await service.uploadFromUrl(input.url, ctx.user.uid);
      } catch (error) {
        throw wrapError(error, 'Synapse upload failed');
      }
    }),

  /** Download content by PieceCID from Filecoin (base64, max 5MB). Owner only. */
  download: protectedProcedure
    .use(requirePermission('entities.read'))
    .input(z.object({ pieceCid: z.string(), contentHash: z.string() }))
    .query(async ({ input, ctx }) => {
      try {
        await assertOwnsPiece(input.contentHash, input.pieceCid, ctx.user.uid);
        const service = await getSynapseService();
        const data = await service.download(input.pieceCid);

        if (data.length > 5 * 1024 * 1024) {
          throw new Error(
            `File too large for tRPC: ${Math.round(data.length / 1024 / 1024)}MB (max 5MB). Use HTTP gateway instead.`
          );
        }

        const base64Data = Buffer.from(data).toString('base64');
        return {
          data: base64Data,
          pieceCid: input.pieceCid,
          originalSize: data.length,
          encodedSize: base64Data.length,
        };
      } catch (error) {
        throw wrapError(error, 'Failed to download from Filecoin');
      }
    }),

  /** Get the HTTP gateway URL for a PieceCID. Owner only. */
  getHttpUrl: protectedProcedure
    .use(requirePermission('entities.read'))
    .input(z.object({ pieceCid: z.string(), contentHash: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertOwnsPiece(input.contentHash, input.pieceCid, ctx.user.uid);
      const baseUrl =
        process.env.NODE_ENV === 'production' ? 'https://your-domain.com' : 'http://localhost:3000';
      return { url: `${baseUrl}/api/filecoin/${input.pieceCid}` };
    }),
});
