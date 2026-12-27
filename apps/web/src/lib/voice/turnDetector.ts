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
/** Below this share of how loud they were just talking, they have stopped. */
const QUIET_SHARE = 0.2;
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
  /** How loud the speech has been lately. Rises over a few ticks, so a bump doesn't set it. */
  private loudness = 0;

  /** `minThreshold` is the quietest level taken for speech: lower it for faint microphones. */
  constructor(
    private readonly startedAt: number,
    private readonly minThreshold = MIN_THRESHOLD
  ) {
    this.trimmedAt = startedAt;
    this.noise = Math.min(this.noise, minThreshold / NOISE_MULTIPLIER);
  }

  /** A hissing microphone, until the browser's noise filter settled: faint, short, and there before anyone could start talking. */
  private wasStartupHiss(): boolean {
    return (
      this.speechStartedAt - this.startedAt < 150 &&
      this.lastLoudAt - this.speechStartedAt < 1200 &&
      this.loudness < 0.05
    );
  }

  push(level: number, now: number): TurnEvent {
    const loud = level > Math.max(this.minThreshold, this.noise * NOISE_MULTIPLIER);

    if (this.speaking) {
      this.loudness = Math.max(this.loudness * 0.99, this.loudness * 0.7 + level * 0.3);
      // The second test is for microphones that hiss louder than the threshold.
      if (loud && level > this.loudness * QUIET_SHARE) this.lastLoudAt = now;
      const done = now - this.lastLoudAt >= SILENCE_MS || now - this.speechStartedAt >= MAX_TURN_MS;
      if (done && this.wasStartupHiss()) {
        this.speaking = false;
        this.loudSince = null;
        return 'none';
      }
      return done ? 'end' : 'none';
    }

    if (loud) {
      this.loudSince ??= now;
      if (now - this.loudSince >= SPEECH_MS) {
        this.speaking = true;
        this.speechStartedAt = this.loudSince;
        this.lastLoudAt = now;
        this.loudness = level;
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
