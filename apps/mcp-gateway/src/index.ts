#!/usr/bin/env node
/**
 * LOAR MCP Gateway — hosted connector at mcp.loar.fun.
 *
 * Paste https://mcp.loar.fun/mcp into Claude, Cursor, or ChatGPT. The client
 * discovers OAuth metadata, signs in with the wallet in the browser, and
 * calls tools over streamable HTTP. /sse remains for older clients.
 *
 * See docs/mcp-hosted-sse-deploy.md.
 */
import http from 'node:http';
import { createGateway } from './gateway.js';
import { parseOAuthAllowlist } from './oauth-allowlist.js';
import { createOAuthStateFromEnv } from './oauth-state.js';

const PORT = Number(process.env.PORT || 3334);
const HOST = process.env.HOST || '0.0.0.0';
const ISSUER = process.env.OAUTH_ISSUER || `http://${HOST}:${PORT}`;

if (!process.env.OAUTH_JWT_SECRET || process.env.OAUTH_JWT_SECRET.length < 32) {
  console.error('ERROR: OAUTH_JWT_SECRET is required (openssl rand -hex 32)');
  process.exit(1);
}
if (!process.env.MCP_GATEWAY_SERVICE_KEY || process.env.MCP_GATEWAY_SERVICE_KEY.length < 32) {
  console.error('ERROR: MCP_GATEWAY_SERVICE_KEY is required (openssl rand -hex 32)');
  process.exit(1);
}
if (!process.env.MCP_KEY_CACHE_SECRET || process.env.MCP_KEY_CACHE_SECRET.length < 32) {
  console.error('ERROR: MCP_KEY_CACHE_SECRET is required and must differ from OAUTH_JWT_SECRET');
  process.exit(1);
}

const oauthState = await createOAuthStateFromEnv();

const gateway = createGateway({
  issuer: ISSUER,
  loarServerUrl: process.env.LOAR_SERVER_URL || 'http://localhost:3000',
  loarWebUrl: process.env.LOAR_WEB_URL || 'http://localhost:3001',
  serviceKey: process.env.MCP_GATEWAY_SERVICE_KEY,
  allowlist: parseOAuthAllowlist(process.env.OAUTH_CLIENT_ALLOWLIST || ''),
  trustProxy: process.env.TRUST_PROXY === '1',
  oauthState,
});
const server = http.createServer(gateway);

server.listen(PORT, HOST, () => {
  console.error(`LOAR MCP Gateway v0.3.0 listening on http://${HOST}:${PORT}`);
  console.error(`  Issuer: ${ISSUER}`);
  console.error(`  Streamable HTTP: ${ISSUER}/mcp`);
  console.error(`  Legacy SSE: ${ISSUER}/sse`);
  console.error(`  OAuth metadata: ${ISSUER}/.well-known/oauth-authorization-server`);
});

function shutdown(signal: string) {
  console.error(`[gateway] ${signal} — closing open MCP sessions`);
  void gateway.close().finally(() => {
    server.close(() => process.exit(0));
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
