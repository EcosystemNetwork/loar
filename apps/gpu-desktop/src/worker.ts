/**
 * Keeps ComfyUI and the LOAR agent running, unless something says pause.
 * Pausing hands the current clip back to LOAR and shuts ComfyUI down, so a game
 * gets all of the video memory.
 */
import type { GpuConfig } from '../../cli/src/gpu';

export type PauseReason = 'user' | 'in-use' | 'gpu-busy' | 'battery';
export type WorkerState = 'stopped' | 'starting' | 'waiting' | 'rendering' | 'paused' | 'error';

export interface WorkerDeps {
  startEngine(
    signal: AbortSignal
  ): Promise<{ url: string; exited: Promise<void>; stop(): Promise<void> }>;
  runAgent(
    cfg: GpuConfig,
    o: { comfyUrl: string; log: (s: string) => void; signal: AbortSignal }
  ): Promise<void>;
  onChange(s: { state: WorkerState; pausedFor: PauseReason[]; error: string | null }): void;
  log(line: string): void;
  /** LOAR no longer knows this GPU: it was removed on the website. */
  onDisconnected(): void;
  retryMs?: number;
}

export class Worker {
  private pauses = new Set<PauseReason>();
  private cfg: GpuConfig | null = null;
  private run: { stop: AbortController; done: Promise<void> } | null = null;
  private state: WorkerState = 'stopped';
  private error: string | null = null;
  private turn: Promise<void> = Promise.resolve();

  constructor(private deps: WorkerDeps) {}

  /** null disconnects. */
  setAccount(cfg: GpuConfig | null) {
    this.cfg = cfg;
    return this.sync(true);
  }

  pause(reason: PauseReason, on: boolean) {
    if (this.pauses.has(reason) === on) return this.turn;
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    return this.sync();
  }

  shutdown() {
    this.cfg = null;
    return this.sync();
  }

  private set(state: WorkerState, error: string | null = null) {
    this.state = state;
    this.error = error;
    this.deps.onChange({ state, pausedFor: [...this.pauses], error });
  }

  /** Bring what is running in line with what is wanted, one change at a time. */
  private sync(restart = false): Promise<void> {
    const wanted = () => this.cfg !== null && this.pauses.size === 0;
    if (restart || !wanted()) this.run?.stop.abort();
    this.turn = this.turn.then(async () => {
      if (this.run?.stop.signal.aborted) {
        await this.run.done;
        this.run = null;
      }
      if (wanted() && !this.run) {
        const stop = new AbortController();
        this.run = { stop, done: this.loop(this.cfg!, stop.signal) };
      } else if (!wanted()) {
        this.set(this.cfg ? 'paused' : 'stopped');
      }
    });
    return this.turn;
  }

  private async loop(cfg: GpuConfig, signal: AbortSignal): Promise<void> {
    const { retryMs = 10_000 } = this.deps;
    let failures = 0;
    while (!signal.aborted) {
      let engine: Awaited<ReturnType<WorkerDeps['startEngine']>> | null = null;
      const crashed = new AbortController();
      try {
        this.set('starting', this.error);
        engine = await this.deps.startEngine(signal);
        void engine.exited.then(() => crashed.abort());
        this.set('waiting');
        await this.deps.runAgent(cfg, {
          comfyUrl: engine.url,
          signal: AbortSignal.any([signal, crashed.signal]),
          log: (line) => {
            this.deps.log(line);
            // The agent's own words (describeJob): "clip ab12cd34: 832x480, 5.0s",
            // "image …", "song …", "voice …", "storyboard …" or "text …", then "clip …: done" for them all.
            // Missing one makes our own render look like a game to GpuGate.
            if (/^clip \w+: (done|failed|dropped|returned)/.test(line)) {
              if (line.endsWith('done')) failures = 0;
              if (!signal.aborted) this.set('waiting');
            } else if (/^(shared )?(clip|image|song|voice|storyboard|text) \w+: /.test(line)) {
              this.set('rendering');
            }
          },
        });
        if (crashed.signal.aborted && !signal.aborted) throw new Error('The video engine stopped.');
      } catch (err) {
        if (!signal.aborted) {
          if ((err as { status?: number }).status === 401) {
            this.cfg = null;
            this.set('stopped', 'This GPU was removed from your LOAR account.');
            this.deps.onDisconnected();
            return;
          }
          failures++;
          this.set('error', (err as Error).message);
          this.deps.log(`problem: ${(err as Error).message}`);
        }
      } finally {
        await engine?.stop();
      }
      if (!signal.aborted) {
        const ms = Math.min(10 * 60_000, retryMs * 2 ** Math.max(0, failures - 1));
        await new Promise<void>((r) => {
          const t = setTimeout(r, ms);
          signal.addEventListener('abort', () => (clearTimeout(t), r()), { once: true });
        });
      }
    }
  }
}
