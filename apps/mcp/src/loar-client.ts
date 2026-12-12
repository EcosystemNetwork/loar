/**
 * LOAR API Client — HTTP client for calling the LOAR tRPC server
 *
 * Used by MCP tools to make authenticated requests to the LOAR server.
 * Authenticates via API key using `Authorization: Bearer loar_<...>`.
 * (Server also accepts the legacy `X-API-Key` header for the same key.)
 */
export class LoarApiError extends Error {
  readonly status: number;
  readonly body: string;
  readonly errorCode: string;
  constructor(status: number, body: string, errorCode: string) {
    super(`LOAR API error (${status}): ${extractErrorMessage(body)}`);
    this.name = 'LoarApiError';
    this.status = status;
    this.body = body;
    this.errorCode = errorCode;
  }
}

/**
 * Pull the human message out of a tRPC error envelope
 * (`{ error: { message, data: { code } } }`, or `{ error: { json: … } }`
 * with a transformer). Zod validation failures arrive as a JSON-encoded
 * issue list in `message`; those are flattened to `path: message` lines.
 * Anything unparseable is returned trimmed, so the agent still sees it.
 */
export function extractErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body);
    const envelope = Array.isArray(parsed) ? parsed[0] : parsed;
    const err = envelope?.error?.json ?? envelope?.error;
    const message = typeof err?.message === 'string' ? err.message : null;
    if (!message) return body.slice(0, 2000);
    try {
      const issues = JSON.parse(message);
      if (Array.isArray(issues) && issues.every((i) => i && typeof i.message === 'string')) {
        return issues
          .map(
            (i) =>
              (Array.isArray(i.path) && i.path.length ? `${i.path.join('.')}: ` : '') + i.message
          )
          .join('; ');
      }
    } catch {
      /* plain message */
    }
    return message;
  } catch {
    return body.slice(0, 2000);
  }
}

function classifyHttpError(status: number, body: string): string {
  if (status === 429) return 'RATE_LIMITED';
  if (status === 401 || status === 403) {
    const b = body.toLowerCase();
    if (b.includes('credit')) return 'INSUFFICIENT_CREDITS';
    if (b.includes('moderation') || b.includes('flagged')) return 'MODERATION_BLOCKED';
    return 'FORBIDDEN';
  }
  if (status === 400 || status === 422) return 'INVALID_INPUT';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status >= 500) return 'UPSTREAM_TIMEOUT';
  return 'INTERNAL_ERROR';
}

export interface LoarClientConfig {
  serverUrl: string;
  apiKey: string;
  /**
   * Optional end-user wallet address. Sent as `X-Loar-End-User-Address` on
   * every request. LOAR server only honors this header when the API key
   * carries the `mcp_server` scope (SSRF/impersonation guard — see
   * apps/server/src/lib/auth.ts). Used by the hosted MCP gateway to
   * attribute calls back to the authenticated OAuth session subject.
   */
  endUserAddress?: string;
}

export class LoarClient {
  private serverUrl: string;
  private apiKey: string;
  private endUserAddress?: string;

  constructor(config: LoarClientConfig) {
    this.serverUrl = config.serverUrl.replace(/\/$/, '');
    this.apiKey = config.apiKey;
    this.endUserAddress = config.endUserAddress;
  }

  /** Base URL of the LOAR API, with no trailing slash. */
  get baseUrl(): string {
    return this.serverUrl;
  }

  private authHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (this.endUserAddress) {
      headers['X-Loar-End-User-Address'] = this.endUserAddress;
    }
    return headers;
  }

  /**
   * Call a tRPC query endpoint
   */
  async query<T = unknown>(path: string, input?: Record<string, unknown>): Promise<T> {
    const url = new URL(`${this.serverUrl}/trpc/${path}`);
    if (input) {
      url.searchParams.set('input', JSON.stringify(input));
    }

    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: this.authHeaders(),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new LoarApiError(res.status, body, classifyHttpError(res.status, body));
    }

    const json = await res.json();
    return json.result?.data as T;
  }

  /**
   * Call a tRPC mutation endpoint
   */
  async mutate<T = unknown>(path: string, input: Record<string, unknown>): Promise<T> {
    const url = `${this.serverUrl}/trpc/${path}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify(input),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new LoarApiError(res.status, body, classifyHttpError(res.status, body));
    }

    const json = await res.json();
    return json.result?.data as T;
  }

  /**
   * Raw GET against a non-tRPC HTTP route (e.g. a Hono endpoint).
   * Used by tools that target Hono routes outside the tRPC router.
   */
  async rawGet<T = unknown>(path: string, query?: Record<string, string | number>): Promise<T> {
    const url = new URL(`${this.serverUrl}${path.startsWith('/') ? path : '/' + path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        url.searchParams.set(k, String(v));
      }
    }
    const res = await fetch(url.toString(), { headers: this.authHeaders() });
    if (!res.ok) {
      const body = await res.text();
      throw new LoarApiError(res.status, body, classifyHttpError(res.status, body));
    }
    return (await res.json()) as T;
  }

  /**
   * Raw POST against a non-tRPC HTTP route (e.g. a Hono endpoint).
   */
  async rawPost<T = unknown>(path: string, body: Record<string, unknown>): Promise<T> {
    const url = `${this.serverUrl}${path.startsWith('/') ? path : '/' + path}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new LoarApiError(res.status, text, classifyHttpError(res.status, text));
    }
    return (await res.json()) as T;
  }
}
