/** What a host could make. Always shown by how busy the GPU is, never as a promise. */

/** Defaults from docs/shared-gpu.md: $0.0125 per 480p clip, 80% to the host. */
export const HOST_USD_PER_480P_CLIP = 0.0125 * 0.8;
/** Past this a creator waits too long, and power eats the pay. */
export const TOO_SLOW_SECONDS = 10 * 60;

export interface Estimate {
  clipsPerHour: number;
  tooSlow: boolean;
  rows: { busyPercent: number; usdPerDay: number; powerUsdPerDay: number | null }[];
}

export function estimate(seconds: number, watts: number | null, usdPerKwh: number): Estimate {
  const clipsPerHour = 3600 / seconds;
  return {
    clipsPerHour,
    tooSlow: seconds > TOO_SLOW_SECONDS,
    rows: [10, 50, 100].map((busyPercent) => {
      const hours = (24 * busyPercent) / 100;
      return {
        busyPercent,
        usdPerDay: clipsPerHour * hours * HOST_USD_PER_480P_CLIP,
        powerUsdPerDay: watts === null ? null : (watts / 1000) * hours * usdPerKwh,
      };
    }),
  };
}
