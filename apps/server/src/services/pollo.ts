/**
 * Pollo.ai Video Generation Service — one key, many video models.
 *
 * Pollo's developer platform (https://docs.pollo.ai) fronts its own Pollo
 * models plus Kling, Veo, Seedance, Hailuo, Vidu, PixVerse, Wan, Happy Horse,
 * MAGI and more behind a single REST surface:
 *
 *   1. POST {BASE}/v1/generation/{provider}/{model}/video  → { taskId, status }
 *   2. GET  {BASE}/v1/generation/{taskId}/status           → poll until
 *      generations[0].status === 'succeed' (url) or 'failed' (failMsg)
 *
 * Auth: `x-api-key` header (BYOK — the user's own Pollo key).
 * Billing: Pollo charges credits at submit time; the status response carries
 * `credit` and `costUsd` ($0.06/credit), which we surface as actualCostUsd.
 * Outputs are retained ~14 days, so callers must rehost (the generation
 * pipeline already pins to permanent storage).
 *
 * Each model's request body is a strict oneOf (Text To Video / Image To
 * Video), so we only send fields that model's variant accepts — see the
 * `PolloModelOptions` flags carried on the registry entry.
 */

const POLLO_API_BASE = 'https://pollo.ai/api/platform';
const POLL_INTERVAL_MS = 8_000;
const POLL_MAX_ATTEMPTS = 150; // ~20 minute ceiling (long 4K/30s renders)

export interface PolloModelOptions {
  /** Image-to-video variant also accepts `aspectRatio` (Veo, MAGI). */
  i2vAspectRatio?: boolean;
  /** Model accepts `negativePrompt` (PixVerse). */
  negativePrompt?: boolean;
  /** Model accepts `seed`. */
  seed?: boolean;
  /** Model accepts `imageTail` (end frame) on image-to-video. */
  imageTail?: boolean;
  /** Model accepts `generateAudio`. */
  audio?: boolean;
  /** Model has a Reference To Video variant taking up to `maxImages` image refs. */
  refs?: { maxImages: number; durations?: number[]; resolutions?: string[] };
  maxDurationAt?: Record<string, number>;
  audioRequiredAbove?: number;
}

export interface PolloVideoOptions {
  apiKey?: string;
  /** `{provider}/{model}` path segment, e.g. 'pollo-ai/pollo-v2-5', 'kling-ai/kling-v4'. */
  modelPath: string;
  prompt: string;
  imageUrl?: string;
  endImageUrl?: string;
  /** Identity/cast reference images. Used only when there is no `imageUrl` and the model supports refs. */
  referenceImageUrls?: string[];
  durationSec?: number;
  /** Already snapped to a value the model accepts, e.g. '720p', '4K'. */
  resolution?: string;
  aspectRatio?: string;
  generateAudio?: boolean;
  negativePrompt?: string;
  seed?: number;
  options?: PolloModelOptions;
  webhookUrl?: string;
  signal?: AbortSignal;
}

export interface PolloVideoResult {
  id: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  videoUrl?: string;
  coverUrl?: string;
  /** Pollo's reported charge for this task (credits × $0.06), when available. */
  actualCostUsd?: number;
  credits?: number;
  error?: string;
}

interface PolloErrorBody {
  errorCode?: string;
  message?: string;
  code?: string | number;
  requestId?: string;
}

interface PolloGeneration {
  id?: string;
  status?: 'waiting' | 'processing' | 'succeed' | 'failed';
  failMsg?: string;
  url?: string;
  cover?: string;
  mediaType?: string;
}

interface PolloTaskStatus {
  taskId?: string;
  status?: 'waiting' | 'processing' | 'succeed' | 'failed';
  credit?: number;
  costUsd?: number;
  generations?: PolloGeneration[];
}

/** Pollo responses are documented bare, but some examples wrap them in `{ code, message, data }`. Accept both. */
function unwrap<T>(json: unknown): T {
  if (json && typeof json === 'object' && 'data' in json && (json as any).data) {
    return (json as any).data as T;
  }
  return json as T;
}

function describeError(status: number, body: PolloErrorBody | undefined): string {
  const code = body?.errorCode ? `${body.errorCode}: ` : '';
  return `Pollo API ${status} — ${code}${body?.message ?? 'request failed'}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Pollo generation aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new Error('Pollo generation aborted'));
      },
      { once: true }
    );
  });
}

/** True when this request will use the model's Reference To Video variant. */
export function usesPolloRefs(
  opts: Pick<PolloVideoOptions, 'imageUrl' | 'referenceImageUrls' | 'options'>
): boolean {
  return Boolean(!opts.imageUrl && opts.options?.refs && opts.referenceImageUrls?.length);
}

export function buildPolloInput(opts: PolloVideoOptions): Record<string, unknown> {
  const o = opts.options ?? {};
  const isI2V = Boolean(opts.imageUrl);
  const input: Record<string, unknown> = { prompt: opts.prompt };
  if (usesPolloRefs(opts)) {
    // Reference To Video: no image/imageTail/negativePrompt in this variant.
    const urls = Array.from(new Set(opts.referenceImageUrls)).slice(0, o.refs!.maxImages);
    input.refs = urls.map((url) => ({ url, type: 'image' }));
    if (opts.aspectRatio) input.aspectRatio = opts.aspectRatio;
    if (opts.durationSec !== undefined) input.duration = opts.durationSec;
    if (opts.resolution) input.resolution = opts.resolution;
    if (o.audio && opts.generateAudio !== undefined) input.generateAudio = opts.generateAudio;
    if (o.seed && opts.seed !== undefined) input.seed = opts.seed;
    return input;
  }
  if (isI2V) {
    input.image = opts.imageUrl;
    if (o.imageTail && opts.endImageUrl) input.imageTail = opts.endImageUrl;
    if (o.i2vAspectRatio && opts.aspectRatio) input.aspectRatio = opts.aspectRatio;
  } else if (opts.aspectRatio) {
    input.aspectRatio = opts.aspectRatio;
  }
  if (opts.durationSec !== undefined) input.duration = opts.durationSec;
  if (opts.resolution) input.resolution = opts.resolution;
  if (o.audio && opts.generateAudio !== undefined) input.generateAudio = opts.generateAudio;
  if (o.negativePrompt && opts.negativePrompt) input.negativePrompt = opts.negativePrompt;
  if (o.seed && opts.seed !== undefined) input.seed = opts.seed;
  return input;
}

class PolloService {
  private async request<T>(
    apiKey: string,
    path: string,
    init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal }
  ): Promise<T> {
    const res = await fetch(`${POLLO_API_BASE}${path}`, {
      method: init.method,
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      throw new Error(describeError(res.status, json as PolloErrorBody | undefined));
    }
    return unwrap<T>(json);
  }

  async createTask(opts: PolloVideoOptions & { apiKey: string }): Promise<string> {
    const body: Record<string, unknown> = { input: buildPolloInput(opts) };
    if (opts.webhookUrl) body.webhookUrl = opts.webhookUrl;
    const created = await this.request<{ taskId?: string }>(
      opts.apiKey,
      `/v1/generation/${opts.modelPath}/video`,
      { method: 'POST', body, signal: opts.signal }
    );
    if (!created.taskId) throw new Error('Pollo API returned no taskId');
    return created.taskId;
  }

  async getTask(apiKey: string, taskId: string, signal?: AbortSignal): Promise<PolloTaskStatus> {
    return this.request<PolloTaskStatus>(
      apiKey,
      `/v1/generation/${encodeURIComponent(taskId)}/status`,
      { method: 'GET', signal }
    );
  }

  async getCreditBalance(apiKey: string): Promise<{
    availableCredits?: number;
    totalCredits?: number;
    availableAmountUsd?: number;
    totalAmountUsd?: number;
  }> {
    return this.request(apiKey, '/v1/credit/balance', { method: 'GET' });
  }

  /** Submit + poll to completion. Returns the shared `{ id, status, videoUrl, error }` shape. */
  async generateVideo(opts: PolloVideoOptions): Promise<PolloVideoResult> {
    if (!opts.apiKey) {
      return {
        id: '',
        status: 'failed',
        error: 'POLLO_API_KEY is not configured — add a Pollo key in /settings/api-keys',
      };
    }
    const apiKey = opts.apiKey;
    let taskId = '';
    try {
      taskId = await this.createTask({ ...opts, apiKey });

      for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
        await sleep(POLL_INTERVAL_MS, opts.signal);
        let task: PolloTaskStatus;
        try {
          task = await this.getTask(apiKey, taskId, opts.signal);
        } catch (err) {
          // Transient poll failures shouldn't abandon a paid task.
          if (opts.signal?.aborted) throw err;
          console.warn(`[pollo] poll ${taskId} failed:`, (err as Error).message);
          continue;
        }
        const gen = task.generations?.find((g) => g.mediaType === 'video') ?? task.generations?.[0];
        const status = gen?.status ?? task.status;
        const actualCostUsd =
          typeof task.costUsd === 'number'
            ? task.costUsd
            : typeof task.credit === 'number'
              ? task.credit * 0.06
              : undefined;

        if (status === 'succeed' && gen?.url) {
          return {
            id: taskId,
            status: 'completed',
            videoUrl: gen.url,
            coverUrl: gen.cover,
            actualCostUsd,
            credits: task.credit,
          };
        }
        if (status === 'failed') {
          return {
            id: taskId,
            status: 'failed',
            error: gen?.failMsg || 'Pollo generation failed',
            actualCostUsd,
            credits: task.credit,
          };
        }
      }
      return { id: taskId, status: 'failed', error: 'Pollo generation timed out' };
    } catch (err) {
      return {
        id: taskId,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Pollo API error',
      };
    }
  }
}

export const polloService = new PolloService();

/** Pick the closest value from a model's supported list (numeric-aware for durations). */
export function snapPolloDuration(want: number | undefined, supported: number[]): number {
  const opts = supported.length ? supported : [5];
  const target = want ?? opts[0];
  return opts.reduce(
    (best, d) => (Math.abs(d - target) < Math.abs(best - target) ? d : best),
    opts[0]
  );
}

/** Map LOAR's resolution strings onto Pollo's (e.g. '4k' → '4K'), falling back to the closest supported tier. */
export function snapPolloResolution(want: string | undefined, supported: string[]): string {
  const norm = (r: string) => r.toLowerCase();
  const toPollo = (r: string) => (norm(r) === '4k' ? '4K' : norm(r) === '2k' ? '2K' : norm(r));
  const height = (r: string) =>
    norm(r) === '4k' ? 2160 : norm(r) === '2k' ? 1440 : parseInt(r, 10) || 720;
  if (!supported.length) return toPollo(want ?? '720p');
  const exact = supported.find((s) => want && norm(s) === norm(want));
  if (exact) return toPollo(exact);
  const target = height(want ?? '720p');
  const best = supported.reduce((a, b) =>
    Math.abs(height(b) - target) < Math.abs(height(a) - target) ? b : a
  );
  return toPollo(best);
}
