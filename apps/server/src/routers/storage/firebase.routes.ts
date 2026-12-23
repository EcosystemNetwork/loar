/**
 * Firebase Storage Router — direct operations on Google Cloud Storage.
 * Extracted from the root appRouter inline definition.
 */
import { TRPCError } from '@trpc/server';
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import { z } from 'zod';
import { firebaseStorageService } from '../../services/firebase-storage';
import { getStorageManager } from '../../services/storage';
import { wrapError } from '../../lib/errors';

async function assertOwnsStorageKey(key: string, uid: string): Promise<void> {
  const hash = key.match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase();
  if (!hash) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Unknown storage object' });
  }
  const manifest = await getStorageManager().getManifest(hash);
  if (!manifest?.ownerIds?.includes(uid)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the file owner' });
  }
}

export const firebaseStorageRouter = router({
  /** Upload a file from URL to Firebase Storage. */
  uploadFromUrl: protectedProcedure
    .use(requirePermission('generation.create'))
    .input(
      z.object({
        url: z.string().min(1, 'URL is required'),
        filename: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const result = await firebaseStorageService.uploadFromUrl(
          input.url,
          input.filename,
          ctx.user.uid
        );
        return {
          key: result,
          url: firebaseStorageService.getPublicUrl(result),
        };
      } catch (error) {
        throw wrapError(error, 'Firebase Storage upload failed');
      }
    }),

  /** Download a file from Firebase Storage (base64, max 5MB). */
  download: protectedProcedure
    .use(requirePermission('entities.read'))
    .input(z.object({ key: z.string() }))
    .query(async ({ input, ctx }) => {
      try {
        await assertOwnsStorageKey(input.key, ctx.user.uid);
        const data = await firebaseStorageService.download(input.key);

        if (data.length > 5 * 1024 * 1024) {
          throw new Error(
            `File too large for tRPC: ${Math.round(data.length / 1024 / 1024)}MB (max 5MB). Use public URL instead.`
          );
        }

        const base64Data = Buffer.from(data).toString('base64');
        return {
          data: base64Data,
          key: input.key,
          originalSize: data.length,
          encodedSize: base64Data.length,
        };
      } catch (error) {
        throw wrapError(error, 'Failed to download from Firebase Storage');
      }
    }),

  /** Get the public URL for a Firebase Storage key. */
  getPublicUrl: protectedProcedure
    .use(requirePermission('entities.read'))
    .input(z.object({ key: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertOwnsStorageKey(input.key, ctx.user.uid);
      return { url: firebaseStorageService.getPublicUrl(input.key) };
    }),
});
