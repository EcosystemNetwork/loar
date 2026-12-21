/** One bar for a job made of several stages, weighted by how long each takes. */
export interface Progress {
  step: string;
  /** 1-based, for "Step 2 of 4". */
  number: number;
  of: number;
  /** Whole job, 0-100. Never goes backwards. */
  percent: number;
  secondsLeft: number | null;
}
export interface Stage {
  id: string;
  label: string;
  /** Rough time on an ordinary machine; corrected by the real pace. */
  seconds: number;
}

export class Plan {
  private best = 0;
  private startedAt: number;
  constructor(
    private stages: Stage[],
    private emit: (p: Progress) => void,
    private now: () => number = Date.now
  ) {
    this.startedAt = now();
  }

  report(id: string, fraction: number) {
    const i = this.stages.findIndex((s) => s.id === id);
    if (i < 0) return;
    const total = this.stages.reduce((n, s) => n + s.seconds, 0);
    const before = this.stages.slice(0, i).reduce((n, s) => n + s.seconds, 0);
    const f = Math.min(1, Math.max(0, fraction));
    this.best = Math.max(this.best, (before + f * this.stages[i].seconds) / total);
    const elapsed = (this.now() - this.startedAt) / 1000;
    // Early on the pace is mostly noise, so trust the plan until a tenth is done.
    const whole = this.best < 0.1 ? total : elapsed / this.best;
    const secondsLeft = elapsed < 3 ? null : Math.round(whole * (1 - this.best));
    this.emit({
      step: this.stages[i].label,
      number: i + 1,
      of: this.stages.length,
      percent: Math.floor(this.best * 100),
      secondsLeft,
    });
  }
}

/** Decoding takes about as long as this many sampling steps (measured: 5.2-5.6). */
const DECODE_STEPS = 5.5;
const LOAD = 0.1;
const LOAD_SECONDS = 20;

/**
 * How far a clip is. ComfyUI's console says when each sampling step ends, then
 * nothing until decoding is over, so in between we go by the time a step took.
 */
export class ClipProgress {
  private phase: 'idle' | 'load' | 'sample' | 'decode' | 'done' = 'idle';
  private since = 0;
  private step = 0;
  private steps = 1;
  private stepSeconds: number | null = null;

  read(text: string, now = Date.now()): void {
    if (text.includes('got prompt')) {
      this.phase = 'load';
      this.since = now;
      this.stepSeconds = null;
    }
    if (this.phase === 'load' || this.phase === 'sample') {
      for (const m of text.matchAll(/\d+%\|[^|]*\|\s*(\d+)\/(\d+)/g))
        this.sampled(+m[1], +m[2], now);
    }
    if (text.includes('Prompt executed')) this.phase = 'done';
  }

  private sampled(step: number, steps: number, now: number) {
    if (this.phase === 'load') {
      this.phase = 'sample';
      this.step = 0;
      this.since = now;
    }
    this.steps = Math.max(1, steps);
    if (step > this.step) {
      this.stepSeconds = (now - this.since) / 1000 / (step - this.step);
      this.step = step;
      this.since = now;
    }
    if (this.step >= this.steps) this.phase = 'decode';
  }

  /** 0 to 1. */
  at(now = Date.now()): number {
    const seconds = (now - this.since) / 1000;
    const units = (n: number) => LOAD + ((1 - LOAD) * n) / (this.steps + DECODE_STEPS);
    switch (this.phase) {
      case 'idle':
        return 0;
      case 'load':
        return LOAD * Math.min(1, seconds / LOAD_SECONDS);
      case 'sample':
        // Up to the edge of the next step, never past it.
        return units(
          this.step + (this.stepSeconds ? Math.min(0.95, seconds / this.stepSeconds) : 0)
        );
      case 'decode': {
        const part = seconds / ((this.stepSeconds ?? 10) * DECODE_STEPS);
        return units(this.steps + DECODE_STEPS * Math.min(0.97, part));
      }
      case 'done':
        return 1;
    }
  }
}
