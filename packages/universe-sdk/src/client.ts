/**
 * TypeScript client for the LOAR Universe API (default https://api.loar.fun).
 * LoarClient handles auth and requests; UniverseHandle scopes calls to one
 * universe (manifest, access requests, terms, licenses, uploads, submissions,
 * webhooks). Errors are thrown as LoarApiError.
 */
import type {
  AccessSummary,
  AcceptTermsInput,
  BuyLicenseInput,
  CreateWebhookInput,
  License,
  LicenseBlock,
  EntityRef,
  Manifest,
  ManifestEntity,
  Offer,
  BarkList,
  NpcBarksInput,
  NpcDialogueInput,
  NpcPlayer,
  NpcReportQuestInput,
  NpcStartQuestInput,
  QuestReport,
  NpcRememberInput,
  NpcScene,
  NpcSceneInput,
  NpcQuestsInput,
  NpcReply,
  NpcStatus,
  ProductionReport,
  QuestList,
  RequestAccessInput,
  RoyaltyReport,
  Grant,
  StoryPoint,
  Submission,
  SubmitInput,
  UpdateWebhookInput,
  Upload,
  Webhook,
  WebhookUpdated,
  WebhookWithSecret,
} from './types.gen';

export const DEFAULT_BASE_URL = 'https://api.loar.fun';

/** AI calls can take minutes. */
const SLOW_MS = 300_000;

export interface LoarClientOptions {
  /** A LOAR API key (`loar_…`). Keep it out of player builds and repos. */
  apiKey: string;
  /** Defaults to https://api.loar.fun */
  baseUrl?: string;
  /** Custom fetch (tests, proxies, older runtimes). Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Retries for 429 and 5xx responses on reads. Default 2. Writes are never retried. */
  maxRetries?: number;
  /** Per-request timeout in ms. Default 60000. */
  timeoutMs?: number;
}

/**
 * An error response from the API. `code` is the server's code, e.g. FORBIDDEN;
 * `reason`, when set, says which rule failed (e.g. URL_NOT_FETCHABLE).
 */
export class LoarApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: unknown[] | undefined;
  readonly reason: string | undefined;

  constructor(status: number, code: string, message: string, issues?: unknown[], reason?: string) {
    super(message);
    this.name = 'LoarApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
    this.reason = reason;
  }
}

export type ManifestResult =
  | { notModified: true; etag: string }
  | { notModified: false; etag: string | null; manifest: Manifest };

export type UploadBody = Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface RequestOptions {
  /** Wait at least this long, for calls that are slower than usual. */
  minTimeoutMs?: number;
  query?: Record<string, string | undefined>;
  json?: unknown;
  body?: BodyInit;
  headers?: Record<string, string>;
  /** Return the raw Response for these statuses instead of throwing. */
  passStatus?: number[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Client for the LOAR Universe API.
 *
 * ```ts
 * const loar = new LoarClient({ apiKey: process.env.LOAR_API_KEY! });
 * const brassport = loar.universe('0xabc…');
 * const { license } = await brassport.access();
 * if (license.acceptRequired && !license.accepted) await brassport.acceptTerms(license.termsId!);
 * const res = await brassport.manifest();
 * ```
 */
export class LoarClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(options: LoarClientOptions) {
    if (!options?.apiKey) throw new Error('LoarClient needs an apiKey');
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('No fetch available; pass options.fetch');
    this.fetchImpl = f.bind(globalThis);
    this.maxRetries = options.maxRetries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  /** Everything you can do in one universe. */
  universe(universeId: string): UniverseHandle {
    return new UniverseHandle(this, universeId);
  }

  /** @internal */
  async request(method: Method, path: string, opts: RequestOptions = {}): Promise<Response> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      ...opts.headers,
    };
    let body = opts.body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    // Only reads are safe to repeat.
    const attempts = method === 'GET' ? this.maxRetries + 1 : 1;
    let last: Response | null = null;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        Math.max(this.timeoutMs, opts.minTimeoutMs ?? 0)
      );
      try {
        last = await this.fetchImpl(url, {
          method,
          headers,
          body,
          signal: controller.signal,
          // Streams need half-duplex in Node's fetch.
          ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
        } as RequestInit);
      } finally {
        clearTimeout(timer);
      }
      const retryable = last.status === 429 || last.status >= 500;
      if (!retryable || attempt === attempts - 1) break;
      const after = Number(last.headers.get('Retry-After'));
      await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 500 * 2 ** attempt);
    }
    const res = last!;
    if (res.ok || opts.passStatus?.includes(res.status)) return res;
    throw await toError(res);
  }

  /** @internal */
  async json<T>(method: Method, path: string, opts?: RequestOptions): Promise<T> {
    const res = await this.request(method, path, opts);
    return (await res.json()) as T;
  }
}

async function toError(res: Response): Promise<LoarApiError> {
  let code = `HTTP_${res.status}`;
  let message = res.statusText || `Request failed with ${res.status}`;
  let issues: unknown[] | undefined;
  let reason: string | undefined;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; reason?: string; message?: string; issues?: unknown[] };
    };
    if (body?.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      issues = body.error.issues;
      reason = body.error.reason;
    }
  } catch {
    // Not JSON; keep the status text.
  }
  return new LoarApiError(res.status, code, message, issues, reason);
}

type Strip<T, K extends string> = Omit<T, K>;

export class UniverseHandle {
  private readonly base: string;

  constructor(
    private readonly client: LoarClient,
    readonly id: string
  ) {
    this.base = `/v1/universes/${encodeURIComponent(id)}`;
  }

  /** Your access level, usage terms, and how to get more. */
  access(): Promise<AccessSummary> {
    return this.client.json('GET', this.base);
  }

  /**
   * The whole universe. Pass the `etag` from a previous call to get
   * `{ notModified: true }` cheaply when canon has not changed.
   */
  async manifest(
    opts: { kinds?: string[]; assets?: boolean; etag?: string } = {}
  ): Promise<ManifestResult> {
    const res = await this.client.request('GET', `${this.base}/manifest`, {
      query: {
        kinds: opts.kinds?.length ? opts.kinds.join(',') : undefined,
        assets: opts.assets === undefined ? undefined : opts.assets ? '1' : '0',
      },
      headers: opts.etag ? { 'If-None-Match': opts.etag } : undefined,
      passStatus: [304],
    });
    if (res.status === 304) return { notModified: true, etag: opts.etag! };
    return {
      notModified: false,
      etag: res.headers.get('ETag'),
      manifest: (await res.json()) as Manifest,
    };
  }

  /**
   * Production status of every entity: which pipeline stages (reference,
   * model, rig, gear) are done, missing, blocked or in review, and what to
   * make next. The summary counts everything; the list is filtered.
   */
  production(
    opts: {
      kinds?: string[];
      missing?: Array<'reference' | 'model' | 'rig' | 'gear'>;
      incompleteOnly?: boolean;
    } = {}
  ): Promise<ProductionReport> {
    return this.client.json('GET', `${this.base}/production`, {
      query: {
        kinds: opts.kinds?.join(','),
        missing: opts.missing?.join(','),
        incomplete: opts.incompleteOnly ? '1' : undefined,
      },
    });
  }

  entity(entityId: string): Promise<ManifestEntity> {
    return this.client.json('GET', `${this.base}/entities/${encodeURIComponent(entityId)}`);
  }

  /** Moments a character can be placed at, in story order. */
  storyPoints(): Promise<StoryPoint[]> {
    return this.client.json('GET', `${this.base}/story-points`);
  }

  /** Characters the universe offers to games. */
  npcs(): Promise<EntityRef[]> {
    return this.client.json('GET', `${this.base}/npcs`);
  }

  /** Whether you can use a character as an NPC, and what is missing. */
  npcStatus(characterId: string): Promise<NpcStatus> {
    return this.client.json(
      'GET',
      `${this.base}/characters/${encodeURIComponent(characterId)}/npc`
    );
  }

  /**
   * What a character says back. They know only what they would know at
   * `storyPoint`. Nothing is stored: pass `history` each time. Without a
   * `message` they speak first.
   */
  dialogue(characterId: string, input: NpcDialogueInput = {}): Promise<NpcReply> {
    return this.client.json(
      'POST',
      `${this.base}/characters/${encodeURIComponent(characterId)}/dialogue`,
      { json: input, minTimeoutMs: SLOW_MS }
    );
  }

  /** Quests a character would give, checked against canon. Generate them ahead of play. */
  quests(characterId: string, input: NpcQuestsInput = {}): Promise<QuestList> {
    return this.client.json(
      'POST',
      `${this.base}/characters/${encodeURIComponent(characterId)}/quests`,
      { json: input, minTimeoutMs: SLOW_MS }
    );
  }

  /** Short lines a character says as players pass by. Generate them ahead of play. */
  barks(characterId: string, input: NpcBarksInput = {}): Promise<BarkList> {
    return this.client.json(
      'POST',
      `${this.base}/characters/${encodeURIComponent(characterId)}/barks`,
      { json: input, minTimeoutMs: SLOW_MS }
    );
  }

  /** Two to four characters talking to each other. Generate it ahead of play. */
  scene(input: NpcSceneInput): Promise<NpcScene> {
    return this.client.json('POST', `${this.base}/scenes`, {
      json: input,
      minTimeoutMs: SLOW_MS,
    });
  }

  /** What characters remember about your players. `playerId` is your own id for them. */
  readonly players = {
    get: (characterId: string, playerId: string): Promise<NpcPlayer> =>
      this.client.json('GET', this.playerPath(characterId, playerId)),
    /** Tell a character what a player did in your game. */
    remember: (
      characterId: string,
      playerId: string,
      input: NpcRememberInput
    ): Promise<NpcPlayer> =>
      this.client.json('PATCH', this.playerPath(characterId, playerId), { json: input }),
    /** Give them a quest without a conversation. Safe to repeat. */
    startQuest: (
      characterId: string,
      playerId: string,
      quest: NpcStartQuestInput['quest']
    ): Promise<NpcPlayer> =>
      this.client.json('POST', `${this.playerPath(characterId, playerId)}/quests`, {
        json: { quest },
      }),
    /** Report how far they are. `progress` holds totals, one for each objective. */
    reportQuest: (
      characterId: string,
      playerId: string,
      questId: string,
      input: NpcReportQuestInput
    ): Promise<QuestReport> =>
      this.client.json(
        'PATCH',
        `${this.playerPath(characterId, playerId)}/quests/${encodeURIComponent(questId)}`,
        { json: input }
      ),
    forget: (
      characterId: string,
      playerId: string
    ): Promise<{ playerId: string; deleted: boolean }> =>
      this.client.json('DELETE', this.playerPath(characterId, playerId)),
  };

  private playerPath(characterId: string, playerId: string) {
    return `${this.base}/characters/${encodeURIComponent(characterId)}/players/${encodeURIComponent(playerId)}`;
  }

  /** Accept usage terms. Binding on your account: only accept what you agreed to. */
  acceptTerms(termsId: AcceptTermsInput['termsId']): Promise<LicenseBlock> {
    return this.client.json('POST', `${this.base}/terms/accept`, { json: { termsId } });
  }

  requestAccess(input: RequestAccessInput = {}): Promise<Grant> {
    return this.client.json('POST', `${this.base}/access-requests`, { json: input });
  }

  readonly submissions = {
    list: (opts: { status?: 'pending' | 'approved' | 'rejected' | 'withdrawn' } = {}) =>
      this.client.json<Submission[]>('GET', `${this.base}/submissions`, {
        query: { status: opts.status },
      }),
    create: (input: SubmitInput) =>
      this.client.json<Submission>('POST', `${this.base}/submissions`, { json: input }),
    /** One submission; `status` and `review` change when the owner decides. */
    get: (submissionId: string) =>
      this.client.json<Submission>(
        'GET',
        `${this.base}/submissions/${encodeURIComponent(submissionId)}`
      ),
    withdraw: (submissionId: string) =>
      this.client.json<Submission>(
        'DELETE',
        `${this.base}/submissions/${encodeURIComponent(submissionId)}`
      ),
  };

  /**
   * Upload a file (up to 100MB) and get a URL to submit. Not a submission by
   * itself: pass the returned `url` to `submissions.create`.
   */
  upload(file: UploadBody, filename: string): Promise<Upload> {
    const body = file instanceof Uint8Array ? new Blob([file as BlobPart]) : (file as BodyInit);
    return this.client.json('POST', `${this.base}/uploads`, {
      query: { filename },
      body,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  }

  /** Upload a file, then submit it for review in one call. */
  async submitFile(
    file: UploadBody,
    filename: string,
    input: Strip<SubmitInput, 'url' | 'dataBase64' | 'filename'>
  ): Promise<Submission> {
    const { url, mimeType } = await this.upload(file, filename);
    return this.submissions.create({ ...input, url, mimeType });
  }

  offers(): Promise<Offer[]> {
    return this.client.json('GET', `${this.base}/offers`);
  }

  readonly licenses = {
    list: () => this.client.json<License[]>('GET', `${this.base}/licenses`),
    /** Take up a free offer. */
    buy: (input: BuyLicenseInput) =>
      this.client.json<License>('POST', `${this.base}/licenses`, { json: input }),
  };

  readonly royalties = {
    list: () => this.client.json<RoyaltyReport[]>('GET', `${this.base}/royalties`),
  };

  readonly webhooks = {
    list: () => this.client.json<Webhook[]>('GET', `${this.base}/webhooks`),
    /** The returned `secret` is shown once. Store it to verify deliveries. */
    create: (input: CreateWebhookInput) =>
      this.client.json<WebhookWithSecret>('POST', `${this.base}/webhooks`, { json: input }),
    update: (webhookId: string, patch: UpdateWebhookInput) =>
      this.client.json<WebhookUpdated>(
        'PATCH',
        `${this.base}/webhooks/${encodeURIComponent(webhookId)}`,
        { json: patch }
      ),
    delete: (webhookId: string) =>
      this.client.json<{ id: string; deleted: boolean }>(
        'DELETE',
        `${this.base}/webhooks/${encodeURIComponent(webhookId)}`
      ),
    test: (webhookId: string) =>
      this.client.json<{ queued: boolean; eventId: string }>(
        'POST',
        `${this.base}/webhooks/${encodeURIComponent(webhookId)}/test`
      ),
  };
}
