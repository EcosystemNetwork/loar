/** A host's rules for one shared GPU, and whether it may take a shared clip now. */
import { z } from 'zod';

const timeZone = z
  .string()
  .max(60)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone');

export const shareLimitsSchema = z.object({
  timeZone,
  /** Share only from `start` until `end` (hours 0–23, may pass midnight). Null: always. */
  hours: z
    .object({ start: z.number().int().min(0).max(23), end: z.number().int().min(0).max(23) })
    .refine((h) => h.start !== h.end, 'Start and end must differ')
    .nullable(),
  maxSize: z.enum(['480p', '720p']),
  /** Shared clips per day in `timeZone`. Null: no limit. */
  dailyClips: z.number().int().min(1).max(1000).nullable(),
});
export type ShareLimits = z.infer<typeof shareLimitsSchema>;

export const DEFAULT_LIMITS: ShareLimits = {
  timeZone: 'UTC',
  hours: null,
  maxSize: '720p',
  dailyClips: null,
};

/** Shared clips in a row a GPU may fail before it stops being offered them. */
export const MAX_FAILURES_IN_A_ROW = 3;
/** Pixels per frame. Every 480p shape is under this and every 720p shape is over. */
const MAX_480P_PIXELS = 500_000;

export type IdleReason = 'busy' | 'failing' | 'hours' | 'daily-limit';

function localTime(now: Date, tz: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/** Today, where the host is. Shared clips are counted against this. */
export const shareDay = (limits: ShareLimits, now = new Date()) =>
  localTime(now, limits.timeZone).day;

export const limitsOf = (agent: { limits?: ShareLimits | null }): ShareLimits =>
  agent.limits ?? DEFAULT_LIMITS;

/** Why a shared GPU is not taking shared clips right now, or null if it is. */
export function idleReason(
  agent: {
    limits?: ShareLimits | null;
    failuresInARow?: number;
    busy?: boolean;
    sharedToday?: { day: string; clips: number } | null;
  },
  now = new Date()
): IdleReason | null {
  const limits = limitsOf(agent);
  const { day, hour } = localTime(now, limits.timeZone);
  if (agent.busy) return 'busy';
  if ((agent.failuresInARow ?? 0) >= MAX_FAILURES_IN_A_ROW) return 'failing';
  if (limits.hours) {
    const { start, end } = limits.hours;
    const open = start < end ? hour >= start && hour < end : hour >= start || hour < end;
    if (!open) return 'hours';
  }
  const today = agent.sharedToday?.day === day ? agent.sharedToday.clips : 0;
  if (limits.dailyClips !== null && today >= limits.dailyClips) return 'daily-limit';
  return null;
}

export const fitsSize = (limits: ShareLimits, size: { width: number; height: number }) =>
  limits.maxSize === '720p' || size.width * size.height < MAX_480P_PIXELS;
