/**
 * Notices other programs using the graphics card. Idle time alone misses games
 * played with a gamepad. While we render, our own load hides everyone else's.
 */
import type { Load } from './machine';

const BUSY_PERCENT = 60; // a desktop alone can show 30%
const BUSY_GB = 4;
const CALM_MS = 60_000;

export class GpuGate {
  private busyAt = -Infinity;
  private streak = 0;

  /** True while the card should be left alone. */
  update(load: Load | null, engine: 'off' | 'waiting' | 'rendering', now: number): boolean {
    if (!load || engine === 'rendering') this.streak = 0;
    else {
      // Our own models sit in memory while we wait, so only load counts then.
      const busy = load.percent >= BUSY_PERCENT || (engine === 'off' && load.usedGb >= BUSY_GB);
      this.streak = busy ? this.streak + 1 : 0;
      // One high reading is noise, unless we are already keeping away.
      if (this.streak >= 2 || (busy && now - this.busyAt < CALM_MS)) this.busyAt = now;
    }
    return now - this.busyAt < CALM_MS;
  }
}
