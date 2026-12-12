/**
 * Streamable HTTP MCP endpoint (POST/GET/DELETE /mcp).
 *
 * Stateful: the first POST opens a session and later requests carry
 * `mcp-session-id`. Each session is bound to the authenticated owner so
 * one token cannot drive another session.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { LoarClient } from './loar-client.js';
import type { ToolDefinition } from './tools.js';

export interface StreamPrincipal {
  ownerKey: string;
  client: LoarClient;
  tools?: ToolDefinition[];
}

interface StreamSession {
  transport: StreamableHTTPServerTransport;
  ownerKey: string;
  close: () => Promise<void>;
}

const MAX_BODY = 1_048_576;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > MAX_BODY) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sessionHeader(req: http.IncomingMessage): string {
  const raw = req.headers['mcp-session-id'];
  return (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
}

export function createStreamableEndpoint(options: {
  authenticate: (req: http.IncomingMessage) => Promise<StreamPrincipal | null>;
  wwwAuthenticate: string;
  /** Connect an MCP server for this principal to the new transport. */
  bindServer: (
    principal: StreamPrincipal,
    transport: Transport
  ) => Promise<{ close: () => Promise<void> }>;
}) {
  const sessions = new Map<string, StreamSession>();

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
      res.writeHead(405, { Allow: 'GET, POST, DELETE' }).end();
      return;
    }
    const principal = await options.authenticate(req);
    if (!principal) {
      res
        .writeHead(401, {
          'Content-Type': 'application/json',
          'WWW-Authenticate': options.wwwAuthenticate,
        })
        .end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const sessionId = sessionHeader(req);
    if (sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing || existing.ownerKey !== principal.ownerKey) {
        res
          .writeHead(404, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: 'unknown session' }));
        return;
      }
      const parsed = req.method === 'POST' ? await parseJsonBody(req, res) : undefined;
      if (parsed === null) return;
      await existing.transport.handleRequest(req, res, parsed);
      return;
    }

    if (req.method !== 'POST') {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'mcp-session-id required' }));
      return;
    }

    const parsed = await parseJsonBody(req, res);
    if (parsed === null) return;

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, entry);
      },
    });
    const bound = await options.bindServer(principal, transport);
    const entry: StreamSession = {
      transport,
      ownerKey: principal.ownerKey,
      close: async () => {
        const id = transport.sessionId;
        if (id) sessions.delete(id);
        await transport.close().catch(() => undefined);
        await bound.close().catch(() => undefined);
      },
    };
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id) sessions.delete(id);
    };
    await transport.handleRequest(req, res, parsed);
  }

  return {
    handle,
    get size() {
      return sessions.size;
    },
    async closeAll() {
      await Promise.allSettled([...sessions.values()].map((session) => session.close()));
      sessions.clear();
    },
  };
}

async function parseJsonBody(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<unknown | null> {
  try {
    const text = await readBody(req);
    if (!text) return undefined;
    return JSON.parse(text) as unknown;
  } catch {
    if (!res.headersSent) {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'invalid json body' }));
    }
    return null;
  }
}
