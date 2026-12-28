import { TRPCError } from '@trpc/server';
import { consumeRateLimit } from '../../middleware/rate-limit';

/** Requests per user per hour. The platform pays for nearly all of them. */
const HOURLY = {
  write: 40,
  talk: 120,
  branch: 60,
  /** Lines for a whole game. `NPC_LINES_PER_HOUR` changes it: the platform pays for each. */
  npc: 300,
  /** So one player can't use up everyone's. */
  npcPlayer: 120,
  /** Players' microphone clips. Their provider key or credits pay. */
  hear: 300,
  quests: 40,
  /** Barks, and characters talking to each other. */
  ambient: 40,
  /** Web searches by characters. Past these they answer from what they know. */
  search: 100,
  searchPlayer: 20,
  /** No AI call, only storage. */
  remember: 1_000,
} as const;

function limitOf(bucket: keyof typeof HOURLY): number {
  const lines = Number(process.env.NPC_LINES_PER_HOUR);
  const raised = Number.isInteger(lines) && lines > 0;
  // A spoken question is heard before it is answered.
  return raised && (bucket === 'npc' || bucket === 'hear') ? lines : HOURLY[bucket];
}

export async function useQuota(uid: string, bucket: keyof typeof HOURLY): Promise<void> {
  const { blocked } = await consumeRateLimit(
    `showrunner:${bucket}:${uid}`,
    60 * 60_000,
    limitOf(bucket)
  );
  if (blocked) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: "You've reached the hourly limit. Try again later.",
    });
  }
}
