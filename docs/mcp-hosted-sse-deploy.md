# Hosted MCP deploy checklist (`mcp.loar.fun`)

Do not deploy from this document. It is the checklist for a later, reviewed deploy.
Nothing here changes production secrets.

The gateway code serves:

- `POST/GET/DELETE /mcp` — streamable HTTP, the URL to paste into Claude, Cursor, or ChatGPT
- `GET /sse` and `POST /messages` — legacy SSE, kept for older clients
- OAuth 2.1 discovery, PKCE, refresh tokens, dynamic client registration, and client-id metadata documents
- `GET /grants` and `DELETE /grants/:id` — list and revoke connected apps for the signed-in wallet

`https://mcp.loar.fun` currently resolves to Railway, presents a `*.up.railway.app` certificate, and returns `404 Application not found`. That hostname is not serving this app.

## 1. DNS and TLS

1. Run the gateway as its own service (see `apps/mcp-gateway/railway.json`). Do not point the hostname at an empty Railway project.
2. Add the custom domain `mcp.loar.fun` on that service so the platform issues a certificate for that name. A CNAME to a `*.up.railway.app` host without the custom domain attached will keep the certificate mismatch.
3. Confirm, from outside the cluster:

```bash
curl -fsS https://mcp.loar.fun/health
curl -fsS https://mcp.loar.fun/.well-known/oauth-protected-resource
curl -fsS -o /dev/null -w '%{http_code}\n' -X POST https://mcp.loar.fun/mcp
```

`/health` should be JSON. The protected-resource document's `resource` should be `https://mcp.loar.fun/mcp`. An unauthenticated `POST /mcp` should be `401` with a `WWW-Authenticate` header pointing at the metadata URL, not `404 Application not found`.

## 2. Environment

Generate new secrets. Do not reuse `OAUTH_JWT_SECRET` as any other key.

```bash
openssl rand -hex 32   # OAUTH_JWT_SECRET
openssl rand -hex 32   # MCP_GATEWAY_SERVICE_KEY  (also set on the LOAR API)
openssl rand -hex 32   # MCP_KEY_CACHE_SECRET     (gateway only, distinct from the JWT secret)
openssl rand -hex 32   # MCP_UPLOAD_GRANT_SECRET  (LOAR API only)
```

Gateway (`apps/mcp-gateway`):

| Variable                  | Required       | Notes                                                                                                                                                |
| ------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OAUTH_ISSUER`            | yes            | `https://mcp.loar.fun`                                                                                                                               |
| `OAUTH_JWT_SECRET`        | yes            | HS256 signing key, 32+ characters                                                                                                                    |
| `MCP_GATEWAY_SERVICE_KEY` | yes            | Same value on the API. 32+ characters                                                                                                                |
| `MCP_KEY_CACHE_SECRET`    | yes            | Encrypts cached `loar_` keys. Must not equal `OAUTH_JWT_SECRET`                                                                                      |
| `LOAR_SERVER_URL`         | yes            | `https://api.loar.fun`                                                                                                                               |
| `LOAR_WEB_URL`            | yes            | `https://loar.fun` (SIWE consent page)                                                                                                               |
| `OAUTH_CLIENT_ALLOWLIST`  | recommended    | `client_id:https://redirect/prefix` entries, comma or newline separated. Still the strict path for pre-registered clients                            |
| `REDIS_URL`               | yes            | Authorization codes, the key cache, grants, refresh tokens, and registered clients. With `NODE_ENV=production` the gateway will not start without it |
| `TRUST_PROXY`             | behind Railway | Set to `1` so per-IP OAuth limits use `X-Forwarded-For`                                                                                              |
| `PORT` / `HOST`           |                | `3334` and `0.0.0.0`                                                                                                                                 |
| `PUBLIC_API_URL`          | no             | This one belongs on the API, not the gateway                                                                                                         |

API (`apps/server`), in addition to the shared service key:

| Variable                  | Required        | Notes                                                       |
| ------------------------- | --------------- | ----------------------------------------------------------- |
| `MCP_GATEWAY_SERVICE_KEY` | yes             | Matches the gateway                                         |
| `MCP_UPLOAD_GRANT_SECRET` | yes for uploads | Signs `loar_get_upload_url` grants. 32+ characters          |
| `PUBLIC_API_URL`          | recommended     | `https://api.loar.fun`. Absolute PUT URL returned to agents |

`OAUTH_CLIENT_ALLOWLIST` examples (prefixes, same rules as PR #38):

```text
claude:https://claude.ai/api/mcp/auth/callback/,
cursor:https://cursor.com/,
chatgpt:https://chatgpt.com/
```

Dynamic registration and CIMD are additional. They do not weaken the allowlist: a client id that appears in the allowlist is still rejected when the redirect does not match its prefix. Registered and CIMD clients must use an exact `https` redirect, or `http` on loopback only.

## 3. What the connector is allowed to do

Hosted keys are minted with the creative scopes (reads, entity writes, generation, canon submit, collab propose). They do not get `mcp_server`, so they do not inherit payments.

`mcp_privileged` is opt-in on the authorize request. It adds `payments.arc`, `payments.swap`, and `marketplace.list`, and it is the only way the hosted tool list includes swaps, Arc pay, API-key minting, NFT mint, and listings.

A wallet's next sign-in revokes older hosted keys that were minted with `mcp_server`. Keys already cached in Redis under the old address-only key are not read back.

## 4. Limits to know before calling it done

- With `REDIS_URL` set, connected apps, refresh tokens, and dynamically registered clients are in Redis and survive restarts. Without it (local dev only) they live in the process and a restart signs everyone out. Live MCP streams are still per-instance, so more than one replica needs sticky sessions.
- The consent screen is `https://loar.fun/oauth/siwe`. It names the client and the redirect, then POSTs the SIWE signature back to the gateway. Wallet sign-in is still the login. There is no separate password account.
- Per-IP limits: `/authorize` and `/callback` 30/minute, `/token` and `/revoke` 60/minute, `/register` 10/hour. Set `TRUST_PROXY=1` on Railway or every user shares the proxy address.
- Upload grants accept only jpeg, png, webp, gif, mp4, webm, mpeg, and wav, with a size cap per type. The PUT handler checks the declared type against the file bytes and does not fetch a URL.

## 5. Rollback

Detach the custom domain. Local stdio (`LOAR_API_KEY`) and a self-hosted `LOAR_MCP_TRANSPORT=http` process do not depend on `mcp.loar.fun`.
