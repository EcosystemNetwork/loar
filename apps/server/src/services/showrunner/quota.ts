import { TRPCError } from '@trpc/server';
import { consumeRateLimit } from '../../middleware/rate-limit';

/** Requests per user per hour. The platform pays for every one of them. */
const HOURLY = { write: 40, talk: 120, branch: 60, npc: 300, quests: 40 } as const;

export async function useQuota(uid: string, bucket: keyof typeof HOURLY): Promise<void> {
  const { blocked } = await consumeRateLimit(
    `showrunner:${bucket}:${uid}`,
    60 * 60_000,
    HOURLY[bucket]
  );
  if (blocked) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: "You've reached the hourly limit. Try again later.",
    });
  }
}
