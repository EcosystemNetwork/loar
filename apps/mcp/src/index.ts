#!/usr/bin/env node
/**
 * LOAR MCP Server
 *
 * Model Context Protocol server that exposes the LOAR platform as tools
 * for AI agents. Any MCP-compatible AI (Claude, OpenClaw, Hermes, Cursor,
 * Copilot, etc.) can discover and use LOAR's capabilities natively through
 * tool-calling.
 *
 * Transports:
 *   - stdio (default) — for Claude Desktop / Cursor / local MCP hosts
 *   - sse            — HTTP + Server-Sent Events for hosted deployments,
 *                      one-click connectors, OpenClaw/Hermes remote
 *                      integrations. Select with LOAR_MCP_TRANSPORT=sse.
 *
 * Configuration via environment variables:
 *   LOAR_SERVER_URL       LOAR tRPC server URL (default: http://localhost:3000)
 *   LOAR_API_KEY          API key for authentication (required, prefix `loar_`)
 *   LOAR_MCP_TRANSPORT    "stdio" | "sse"  (default: "stdio")
 *   LOAR_MCP_PORT         Port for SSE mode (default: 3333)
 *   LOAR_MCP_HOST         Bind host for SSE mode (default: 127.0.0.1)
 *
 * Permission enforcement lives on the server: each API key carries scoped
 * permissions (see apps/server/src/lib/apiKeys.ts). If the key is missing
 * a required scope, the server returns FORBIDDEN and this server relays
 * the structured error code to the agent.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { loopbackRequestAllowed, sseListenerAllowed, sseRequestAuthorized } from './sse-auth.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { LoarApiError, LoarClient } from './loar-client.js';
import { ALL_TOOLS, type ToolDefinition } from './tools.js';
import { createStreamableEndpoint } from './streamable.js';

// Public surface — consumed by @loar/mcp-gateway for hosted SSE deployments.
// Everything else in this module is the stdio/SSE entry point.
export { LoarClient, LoarApiError } from './loar-client.js';
export { ALL_TOOLS, toolsForSession } from './tools.js';
export { createStreamableEndpoint } from './streamable.js';

// ── Entry-point detection ──────────────────────────────────────────────
//
// This file is both a library (imported by @loar/mcp-gateway) AND a CLI
// binary (installed as `loar-mcp-server` via package.json bin). Env-var
// checks and `main()` must only run in the CLI case — otherwise importing
// this module from another app triggers a spurious exit.
//
// Detection: compare import.meta.url to the resolved path of the process's
// entry file. Works across Node versions, symlinks, and npm `bin` wrappers.

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
}

export const SERVER_VERSION = '0.3.0';

/**
 * Sent to the client at initialize. Hosts put this in the model's context,
 * so it carries the rules an agent needs before its first call.
 */
export const SERVER_INSTRUCTIONS = `LOAR: a cinematic universe studio. Story universes (characters, places, lore) plus AI image, video, voice, music and 3D generation and editing.

- Generation and edits spend the user's credits. Before any paid call, run loar_estimate_cost and loar_get_credits, show the credit cost, and wait for the user to approve. Pass a new clientToken on every paid call so a retry does not charge twice. INSUFFICIENT_CREDITS means they need to buy credits, not that you should retry.
- Genre presets (ugc, kids-stories, anime, sci-fi) set models, framing and style; explicit arguments override a preset. Pass castMemberIds and referenceBundleEntityId to keep characters consistent. The kids-stories preset refuses realistic violence.
- Generation tools return a jobId (or generationId). Ask the client for progress, or call loar_get_job_status once when the user asks; do not poll in a loop. loar_cancel_generation stops a job; credits are not refunded on cancel.
- The user may have their own GPU connected: loar_gpu_status lists the models it can run. Pass one as model to loar_generate_image, loar_generate_video or loar_generate_music, or use loar_gpu_voice for speech. Use it when the user asks for their GPU or for free generation. If loar_estimate_cost shows 0 credits for that model, no cost approval is needed. A failed GPU job never moves to a paid model by itself; ask before switching.
- Universes and entities are also readable as resources (loar://universe/<id>, loar://entity/<id>) without spending anything.
- For characters in 3D: loar_entity_to_3d (model), loar_rig_character or loar_make_character_puppet (rig), loar_animation_catalog then loar_animate_character (clips).
- Game devs and artists working with someone else's universe: start with loar_universe_access, then loar_universe_manifest.
- To make a character talk in a game: loar_npc_list to pick one, loar_npc_setup, and follow its steps. A LOAR API key never goes inside a game.
- Taking a licence, accepting terms, listing for sale and creating API keys grant rights or sell work. Do them only when the user has asked for that exact action.`;

// ── Input Size Validation (defense-in-depth) ───────────────────────────

const MAX_STRING_LENGTH = 10_000; // 10 KB per string field
const MAX_TOTAL_INPUT_SIZE = 50_000; // 50 KB total input

function validateInputSize(args: Record<string, unknown>): string | null {
  const serialized = JSON.stringify(args);
  if (serialized.length > MAX_TOTAL_INPUT_SIZE) {
    return `Input too large (${serialized.length} bytes, max ${MAX_TOTAL_INPUT_SIZE})`;
  }
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string' && value.length > MAX_STRING_LENGTH) {
      return `Field "${key}" too large (${value.length} chars, max ${MAX_STRING_LENGTH})`;
    }
  }
  return null;
}

// ── Structured Error Response Helpers ─────────────────────────────────

type ErrorCode =
  | 'INSUFFICIENT_CREDITS'
  | 'RATE_LIMITED'
  | 'MODERATION_BLOCKED'
  | 'INVALID_INPUT'
  | 'UPSTREAM_TIMEOUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'UNKNOWN_TOOL'
  | 'INTERNAL_ERROR';

function errorResponse(message: string, errorCode: ErrorCode) {
  return {
    content: [{ type: 'text' as const, text: message }],
    isError: true,
    _meta: { errorCode },
  };
}

// ── Progress notification polling ──────────────────────────────────────
//
// When the client includes `_meta.progressToken` on a tool call, we poll
// the unified `jobs.status` endpoint every 2s and emit
// `notifications/progress` until the job reaches a terminal state. This
// lets long-running async tools (threed.*, studio.createEntityPack) stream
// status to the agent's chat without blocking the tool result.

const POLL_INTERVAL_MS = 2000;
const MAX_POLL_DURATION_MS = 10 * 60 * 1000;
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const JOB_KINDS = ['video', 'image', 'voice', '3d', 'studio'] as const;
type JobKind = (typeof JOB_KINDS)[number];

interface NormalizedJob {
  jobId: string;
  kind: JobKind;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number | null;
  message: string | null;
  resultUrl: string | null;
  resultUrls: string[] | null;
  errorCode: string | null;
}

function extractJobIdFromResult(result: unknown): { jobId: string; kind?: JobKind } | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  // Tools use different conventions: videoGenerations use `generationId`,
  // studio uses `jobId`.
  const rawId = r.jobId ?? r.generationId;
  if (typeof rawId !== 'string' || !rawId) return null;
  return { jobId: rawId };
}

function isTerminalResult(result: unknown): boolean {
  if (!result || typeof result !== 'object') return true;
  const status = (result as Record<string, unknown>).status;
  return typeof status === 'string' && TERMINAL_STATUSES.has(status);
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Poll jobs.status for a jobId, emitting notifications/progress on each
 * cycle. Resolves when the job reaches a terminal state or timeout expires.
 * Never throws — polling errors are swallowed so transient Firestore blips
 * don't abort the stream.
 */
async function pollAndStream(
  server: Server,
  client: LoarClient,
  jobId: string,
  progressToken: string | number,
  signal: AbortSignal
): Promise<NormalizedJob | null> {
  const start = Date.now();
  let lastJob: NormalizedJob | null = null;

  while (Date.now() - start < MAX_POLL_DURATION_MS) {
    if (signal.aborted) return lastJob;
    try {
      const job = await client.query<NormalizedJob>('jobs.status', { jobId });
      lastJob = job;
      await server.notification({
        method: 'notifications/progress',
        params: {
          progressToken,
          progress: job.progress ?? 0,
          total: 100,
          ...(job.message ? { message: job.message } : {}),
        },
      });
      if (TERMINAL_STATUSES.has(job.status)) return job;
    } catch {
      // Transient poll failure — keep going.
    }
    await sleepWithAbort(POLL_INTERVAL_MS, signal);
  }
  return lastJob;
}

// ── Handler Setup ──────────────────────────────────────────────────────
//
// Factored out so both stdio and SSE transports get the same surface.
// Each SSE session creates a fresh Server + handlers pair because the
// MCP SDK's Server binds to a single transport. The shared LoarClient
// is reused across all sessions (single tenant / single API key).
//
// Cancellation model:
//   The MCP SDK's Protocol class registers its own `notifications/cancelled`
//   handler that aborts the in-flight request's AbortSignal. We do NOT
//   register a competing handler. For agent-visible cancellation, use the
//   `loar_cancel_generation` tool — see skills/loar-video/SKILL.md Example 10.

export function setupHandlers(
  server: Server,
  client: LoarClient,
  options?: { tools?: ToolDefinition[] }
) {
  const tools = options?.tools ?? ALL_TOOLS;
  // ── List Tools ──────────────────────────────────────────────────────
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: tools.map((tool) => ({
        name: tool.name,
        ...(tool.annotations?.title ? { title: tool.annotations.title } : {}),
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      })),
    };
  });

  // ── List Resources ──────────────────────────────────────────────────
  interface ServerResourceEntry {
    uri: string;
    name: string;
    description?: string;
    mimeType: string;
  }

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    try {
      const result = await client.query<{
        resources: ServerResourceEntry[];
        nextCursor?: string;
      }>('mcp.resources.list', {});
      return {
        resources: (result?.resources ?? []).map((r) => ({
          uri: r.uri,
          name: r.name,
          description: r.description,
          mimeType: r.mimeType,
        })),
        ...(result?.nextCursor ? { nextCursor: result.nextCursor } : {}),
      };
    } catch {
      return { resources: [] };
    }
  });

  // ── Read Resource ───────────────────────────────────────────────────
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params;
    try {
      const result = await client.query<{
        uri: string;
        mimeType: string;
        text: string;
      }>('mcp.resources.read', { uri });
      return {
        contents: [
          {
            uri: result.uri,
            mimeType: result.mimeType,
            text: result.text,
          },
        ],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to read resource ${uri}: ${message}`);
    }
  });

  // ── Call Tool ───────────────────────────────────────────────────────
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    const tool = tools.find((t) => t.name === name);

    if (!tool) {
      return errorResponse(`Unknown tool: ${name}`, 'UNKNOWN_TOOL');
    }

    const inputArgs = (args || {}) as Record<string, unknown>;

    // Input size validation
    const sizeError = validateInputSize(inputArgs);
    if (sizeError) {
      return errorResponse(`Input validation failed: ${sizeError}`, 'INVALID_INPUT');
    }

    // Format check only; the server checks that the ID exists.
    const ID_RE = /^0x[0-9a-fA-F]{40}$/;
    const ADDRESS_KEYS = new Set(['universeAddress', 'address', 'walletAddress']);
    for (const [key, value] of Object.entries(inputArgs)) {
      if (ADDRESS_KEYS.has(key) && typeof value === 'string' && !ID_RE.test(value)) {
        return errorResponse(`Invalid ID for "${key}": ${value}`, 'INVALID_INPUT');
      }
    }

    try {
      const result = await tool.handler(client, inputArgs);

      // Optional progress streaming — if the client asked for progress AND
      // the tool returned an async non-terminal job, poll and emit
      // notifications/progress until the job finishes (or the budget expires).
      const progressToken = request.params._meta?.progressToken as string | number | undefined;
      const jobRef = extractJobIdFromResult(result);
      if (progressToken !== undefined && jobRef && !isTerminalResult(result)) {
        const finalJob = await pollAndStream(
          server,
          client,
          jobRef.jobId,
          progressToken,
          extra.signal
        );
        const combined = { initial: result, final: finalJob };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(combined, null, 2) }],
        };
      }

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      if (error instanceof LoarApiError) {
        return errorResponse(error.message, error.errorCode as ErrorCode);
      }
      const message = error instanceof Error ? error.message : String(error);
      return errorResponse(`Error: ${message}`, 'INTERNAL_ERROR');
    }
  });
}

export function createServer(): Server {
  return new Server(
    {
      name: 'loar',
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
      instructions: SERVER_INSTRUCTIONS,
    }
  );
}

// ── Transports ─────────────────────────────────────────────────────────

async function startStdio(client: LoarClient, upstreamUrl: string) {
  const server = createServer();
  setupHandlers(server, client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`LOAR MCP Server v${SERVER_VERSION} started (stdio, upstream: ${upstreamUrl})`);
}

/**
 * SSE transport — one MCP session per `GET /sse` request, dispatched by
 * sessionId on subsequent `POST /messages?sessionId=<id>` calls.
 *
 * Endpoints:
 *   GET  /sse                          — open a new session; response is an SSE stream
 *   POST /messages?sessionId=<id>      — send a JSON-RPC message to an open session
 *   GET  /health                       — { ok, sessions, version }
 */
export function createMcpHttpServer(cfg: {
  client: LoarClient;
  host: string;
  sseToken?: string;
  /** When false, only /mcp and /health are served. */
  enableSse?: boolean;
}): http.Server {
  const enableSse = cfg.enableSse !== false;
  const sessions = new Map<string, { server: Server; transport: SSEServerTransport }>();
  const streamable = createStreamableEndpoint({
    wwwAuthenticate: 'Bearer',
    authenticate: async (req) => {
      if (!sseRequestAuthorized(req.headers.authorization, cfg.sseToken, cfg.host)) return null;
      return { ownerKey: 'local', client: cfg.client };
    },
    bindServer: async (principal, transport) => {
      const mcp = createServer();
      setupHandlers(mcp, principal.client, { tools: principal.tools });
      await mcp.connect(transport);
      return { close: () => mcp.close() };
    },
  });

  const httpServer = http.createServer(async (req, res) => {
    if (!loopbackRequestAllowed(req.headers, cfg.host)) {
      res
        .writeHead(403, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'Host or Origin not allowed' }));
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      res.writeHead(400).end('Bad Request');
      return;
    }

    if (url.pathname === '/mcp') {
      await streamable.handle(req, res);
      return;
    }

    const authed =
      url.pathname === '/health' ||
      sseRequestAuthorized(req.headers.authorization, cfg.sseToken, cfg.host);
    if (!authed && enableSse && (url.pathname === '/sse' || url.pathname === '/messages')) {
      res
        .writeHead(401, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'Bearer token required' }));
      return;
    }

    // ── GET /sse: open a session ─────────────────────────────────────
    if (enableSse && req.method === 'GET' && url.pathname === '/sse') {
      const transport = new SSEServerTransport('/messages', res);
      const server = createServer();
      setupHandlers(server, cfg.client);
      try {
        await server.connect(transport);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[sse] connect failed: ${msg}`);
        try {
          res.writeHead(500).end();
        } catch {
          /* res may already be committed by SSE transport */
        }
        return;
      }
      sessions.set(transport.sessionId, { server, transport });
      console.error(`[sse] session opened: ${transport.sessionId} (active=${sessions.size})`);
      const cleanup = () => {
        if (sessions.delete(transport.sessionId)) {
          console.error(`[sse] session closed: ${transport.sessionId} (active=${sessions.size})`);
          void transport.close().catch(() => {});
          void server.close().catch(() => {});
        }
      };
      req.on('close', cleanup);
      transport.onclose = cleanup;
      return;
    }

    // ── POST /messages: route to an existing session ─────────────────
    if (enableSse && req.method === 'POST' && url.pathname === '/messages') {
      const sessionId = url.searchParams.get('sessionId');
      if (!sessionId) {
        res
          .writeHead(400, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'sessionId query param required' }));
        return;
      }
      const entry = sessions.get(sessionId);
      if (!entry) {
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: `Unknown sessionId: ${sessionId}` }));
        return;
      }
      try {
        await entry.transport.handlePostMessage(req, res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[sse] handlePostMessage failed (${sessionId}): ${msg}`);
        if (!res.headersSent) {
          res.writeHead(500).end(msg);
        }
      }
      return;
    }

    // ── GET /health: liveness check ──────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          sessions: sessions.size + streamable.size,
          version: SERVER_VERSION,
        })
      );
      return;
    }

    res.writeHead(404).end();
  });

  return httpServer;
}

async function startSse(
  client: LoarClient,
  cfg: { host: string; port: number; upstreamUrl: string; sseToken?: string; enableSse?: boolean }
) {
  const httpServer = createMcpHttpServer({
    client,
    host: cfg.host,
    sseToken: cfg.sseToken,
    enableSse: cfg.enableSse,
  });

  const mode = cfg.enableSse === false ? 'HTTP' : 'SSE+HTTP';
  httpServer.listen(cfg.port, cfg.host, () => {
    console.error(
      `LOAR MCP Server v${SERVER_VERSION} (${mode}) listening on http://${cfg.host}:${cfg.port}`
    );
    console.error(`  Upstream: ${cfg.upstreamUrl}`);
    console.error(`  Streamable HTTP: http://${cfg.host}:${cfg.port}/mcp`);
    if (cfg.enableSse !== false) {
      console.error(`  Legacy SSE:      http://${cfg.host}:${cfg.port}/sse`);
    }
    console.error(`  Health:          http://${cfg.host}:${cfg.port}/health`);
  });

  const shutdown = () => {
    console.error('[mcp] shutting down');
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// ── Start (CLI-only) ───────────────────────────────────────────────────

async function main() {
  // Defer env-var reads + the LoarClient instantiation until we're running
  // as a CLI — importing this module as a library (e.g. from the hosted
  // gateway) must not touch LOAR_API_KEY.
  const LOAR_SERVER_URL = process.env.LOAR_SERVER_URL || 'http://localhost:3000';
  const LOAR_API_KEY = process.env.LOAR_API_KEY;
  const LOAR_MCP_TRANSPORT = (process.env.LOAR_MCP_TRANSPORT || 'stdio').toLowerCase();
  const LOAR_MCP_PORT_RAW = process.env.LOAR_MCP_PORT;
  const LOAR_MCP_PORT = Number(LOAR_MCP_PORT_RAW || 3333);

  if (!LOAR_API_KEY) {
    console.error('ERROR: LOAR_API_KEY environment variable is required');
    console.error('Generate one at https://loar.fun (Settings → API Keys).');
    console.error('The key must include the scopes for the tools you intend to call.');
    process.exit(1);
  }
  if (!LOAR_API_KEY.startsWith('loar_')) {
    console.error("ERROR: LOAR_API_KEY does not look valid (expected prefix 'loar_')");
    process.exit(1);
  }
  if (!['stdio', 'sse', 'http'].includes(LOAR_MCP_TRANSPORT)) {
    console.error(
      `ERROR: LOAR_MCP_TRANSPORT must be "stdio", "sse", or "http" (got: "${LOAR_MCP_TRANSPORT}")`
    );
    process.exit(1);
  }
  if (LOAR_MCP_TRANSPORT === 'sse' || LOAR_MCP_TRANSPORT === 'http') {
    if (!Number.isInteger(LOAR_MCP_PORT) || LOAR_MCP_PORT < 1 || LOAR_MCP_PORT > 65535) {
      console.error(`ERROR: LOAR_MCP_PORT must be a valid port (got: ${LOAR_MCP_PORT_RAW})`);
      process.exit(1);
    }
  }

  const client = new LoarClient({ serverUrl: LOAR_SERVER_URL, apiKey: LOAR_API_KEY });
  const LOAR_MCP_HOST = process.env.LOAR_MCP_HOST || '127.0.0.1';

  if (LOAR_MCP_TRANSPORT === 'sse' || LOAR_MCP_TRANSPORT === 'http') {
    const sseToken = process.env.LOAR_MCP_HTTP_TOKEN || process.env.LOAR_MCP_SSE_TOKEN;
    if (!sseListenerAllowed(LOAR_MCP_HOST, sseToken)) {
      console.error(
        'ERROR: LOAR_MCP_HTTP_TOKEN or LOAR_MCP_SSE_TOKEN (at least 16 chars) is required when LOAR_MCP_HOST is not loopback'
      );
      process.exit(1);
    }
    await startSse(client, {
      host: LOAR_MCP_HOST,
      port: LOAR_MCP_PORT,
      upstreamUrl: LOAR_SERVER_URL,
      sseToken,
      enableSse: LOAR_MCP_TRANSPORT !== 'http',
    });
  } else {
    await startStdio(client, LOAR_SERVER_URL);
  }
}

if (isCliEntrypoint()) {
  main().catch((err) => {
    console.error('Failed to start LOAR MCP server:', err);
    process.exit(1);
  });
}
