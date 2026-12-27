/**
 * Decides when someone has finished talking, from microphone loudness alone.
 *
 * Feed it a level every ~50 ms. It learns the room's background noise while
 * nobody is speaking, so a loud fan doesn't read as speech.
 */
export type TurnEvent =
  | 'none'
  /** The user just started speaking. */
  | 'speech'
  /** The user finished: send what was recorded. */
  | 'end'
  /** Long lead-in silence: restart the recording so it isn't uploaded. */
  | 'trim'
  /** Nobody has spoken for a while: end the conversation. */
  | 'idle';

const MIN_THRESHOLD = 0.015;
const NOISE_MULTIPLIER = 3;
/** Shorter bursts are clicks and bumps, not words. */
const SPEECH_MS = 150;
const SILENCE_MS = 1100;
const MAX_TURN_MS = 45_000;
const TRIM_MS = 8_000;
const IDLE_MS = 60_000;

export class TurnDetector {
  private noise = 0.004;
  private speaking = false;
  private loudSince: number | null = null;
  private lastLoudAt = 0;
  private speechStartedAt = 0;
  private trimmedAt: number;

  constructor(private readonly startedAt: number) {
    this.trimmedAt = startedAt;
  }

  push(level: number, now: number): TurnEvent {
    const loud = level > Math.max(MIN_THRESHOLD, this.noise * NOISE_MULTIPLIER);

    if (this.speaking) {
      if (loud) this.lastLoudAt = now;
      const done = now - this.lastLoudAt >= SILENCE_MS || now - this.speechStartedAt >= MAX_TURN_MS;
      return done ? 'end' : 'none';
    }

    if (loud) {
      this.loudSince ??= now;
      if (now - this.loudSince >= SPEECH_MS) {
        this.speaking = true;
        this.speechStartedAt = this.loudSince;
        this.lastLoudAt = now;
        return 'speech';
      }
      return 'none';
    }

    this.loudSince = null;
    this.noise = this.noise * 0.95 + level * 0.05;
    if (now - this.startedAt >= IDLE_MS) return 'idle';
    if (now - this.trimmedAt >= TRIM_MS) {
      this.trimmedAt = now;
      return 'trim';
    }
    return 'none';
  }
}
