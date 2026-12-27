# Deployment Guide

## Canonical Deployment Path

| Layer                    | Platform       | How it deploys                                                                                                   |
| ------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Web frontend**         | **Netlify**    | Push to `main`, through Netlify's own Git integration                                                            |
| **Server + MCP gateway** | **Railway**    | Push to `main`, through [`deploy-railway.yml`](../.github/workflows/deploy-railway.yml), when their files change |
| **Other services**       | **Railway**    | Not deployed by GitHub Actions. Deploy them from Railway                                                         |
| **Mobile**               | **Expo (EAS)** | `eas build` / `eas submit`                                                                                       |

You can also run the server and indexer yourself with [Docker Compose](#docker-deployment-self-hosted). Production does not use it.

## Architecture

What runs in production:

| Service             | Source                   | Address          | Health check   | Platform |
| ------------------- | ------------------------ | ---------------- | -------------- | -------- |
| `loar` (server)     | `apps/server`            | `api.loar.fun`   | `GET /health`  | Railway  |
| `mcp-gateway`       | `apps/mcp-gateway`       | `mcp.loar.fun`   | `GET /health`  | Railway  |
| `loar-indexer`      | `apps/indexer`           | `idx.loar.fun`   | `GET /health`  | Railway  |
| `solana-indexer`    | `apps/solana-indexer`    | no custom domain | `GET /healthz` | Railway  |
| `storyboard-worker` | `apps/storyboard-worker` | no custom domain | `GET /health`  | Railway  |
| `Redis`             | `redis` image            | private          | —              | Railway  |
| Web                 | `apps/web`               | `loar.fun`       | —              | Netlify  |

Production has no separate generation worker. The server runs generation jobs itself, up to `WORKER_CONCURRENCY` (default 5) at a time. `GET /health` on the server reports Redis and queue status. See [adding a worker](#service-2-optional-loar-generation-worker) for splitting jobs out.

## Quick Start (Local Development)

```bash
# 1. Clone and install
git clone <repo-url> && cd loar
pnpm install

# 2. Configure environment
cp .env.example .env
# Edit .env — at minimum set SIWE_JWT_SECRET (see docs/environment.md)

# 3. Start all services
pnpm dev
# Or individual services:
#   make dev-web      (port 3001)
#   make dev-server   (port 3000)
#   make dev-indexer  (port 42069)
```

## Railway Deployment (Production)

Railway manages containers, networking, and HTTPS. Pushes to `main` reach it through [GitHub Actions](#deploy-workflow-githubworkflowsdeploy-railwayyml), not through Railway's own GitHub trigger. This section is for setting up a new project.

### Setup

1. Create a [Railway](https://railway.com) project and connect your GitHub repo
2. Add a **Redis** database: "+ New" → "Database" → "Add Redis". Railway exposes it as reference variable `${{Redis.REDIS_URL}}`.
3. Add these services from the same repo:

#### Service 1: loar-server

- Root directory: `apps/server`
- Railway reads `apps/server/railway.toml` automatically
- Set env vars in the Railway dashboard:

| Variable                     | Required | Notes                                                                                          |
| ---------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `PORT`                       | Yes      | `3000`                                                                                         |
| `NODE_ENV`                   | Yes      | `production`                                                                                   |
| `SIWE_JWT_SECRET`            | Yes      | `openssl rand -hex 32`                                                                         |
| `CORS_ORIGIN`                | Yes      | `https://loar.fun`                                                                             |
| `FIREBASE_SERVICE_ACCOUNT`   | Yes      | JSON string of service account                                                                 |
| `RPC_URL`                    | Yes      | Base / Sepolia RPC URL                                                                         |
| `LOAR_TOKEN_ADDRESS`         | Yes      | Token contract address                                                                         |
| `TREASURY_ADDRESS`           | Yes      | Treasury wallet address                                                                        |
| `REDIS_URL`                  | Yes      | Set to `${{Redis.REDIS_URL}}` (reference). Without it, generation jobs run inline and time out |
| `GENERATION_WORKER_DISABLED` | Optional | Set to `true` only if you add the worker service below. With no worker, jobs would never run   |
| AI keys, storage keys        | Optional | Features degrade gracefully without these                                                      |

#### Service 2 (optional): loar-generation-worker

Only needed to scale generation separately from the API. Add it first, then set `GENERATION_WORKER_DISABLED=true` on the server.

- Root directory: `apps/server`
- Config file: `apps/server/railway.worker.toml`
  - Railway does **not** auto-discover non-default `.toml` files. In the service settings, under Build & Deploy, set **Config File** to `apps/server/railway.worker.toml`.
- Do not expose a public domain or configure an HTTP health-check path
- Copy the server's Firebase, AI provider, storage, and `REDIS_URL` variables into this service
- Set `WORKER_CONCURRENCY` to the number of generation jobs this replica may process concurrently (default `5`)
- Scale this service independently; total concurrency is replicas × `WORKER_CONCURRENCY`

#### Service 3: loar-indexer

- Root directory: `apps/indexer`
- Railway reads `apps/indexer/railway.toml` automatically
- Set env vars:

| Variable           | Required | Notes                                 |
| ------------------ | -------- | ------------------------------------- |
| `PONDER_RPC_URL_2` | Yes      | Your RPC endpoint                     |
| `PONDER_CHAIN`     | Optional | `sepolia` (default) or `base-sepolia` |

### Custom Domains

In Railway, add custom domains to each service:

- `api.loar.fun` → server service
- `idx.loar.fun` → indexer service

Then update Netlify env vars:

- `VITE_SERVER_URL` = `https://api.loar.fun`
- `VITE_PONDER_URL` = `https://idx.loar.fun`

---

## Docker Deployment (Self-Hosted)

An alternative to Railway for running the server, worker and indexer on your own machine. Nothing deploys to it automatically: pull and rebuild by hand. Here, unlike on Railway, generation runs in a separate `worker` container.

### Prerequisites

- Docker Engine 20+ with Compose V2
- `.env` file configured at repo root (see [environment.md](./environment.md))

### Build & Run

```bash
# Build all containers
docker compose build

# Start in detached mode
docker compose up -d

# View logs
docker compose logs -f

# Stop
docker compose down
```

Or use Make targets:

```bash
make docker-build
make docker-up
make docker-logs
make docker-down
make docker-restart   # rebuild + restart
make smoke-test       # run 5 smoke tests against localhost
make rollback         # roll back to previous SHA (see Rollback below)
```

### Environment Variables in Docker

- **Server & Indexer**: `.env` is injected at runtime via `env_file` in `docker-compose.yml`
- **Web**: `VITE_*` variables are baked at build time by Vite. On Netlify, set them in the site dashboard — Netlify rebuilds on every push automatically.

### Health Checks

All services expose health endpoints. Docker checks them every 30s and restarts unresponsive containers.

```bash
# Manual verification
curl http://localhost:3000/health   # Server — returns JSON with status, uptime, env
curl http://localhost:42069/health  # Indexer — returns JSON with status
# Web health is monitored by Netlify (dashboard → Deploys)
```

### Build Details

**Server** (`apps/server/Dockerfile`):

- Multi-stage: builder (esbuild bundle) → production (runtime only)
- Bundles to single ESM file, excludes `better-sqlite3` (native module)
- Production image: `node:20-alpine` + `curl` (for healthcheck)

**Web**: deployed via Netlify (see [Netlify section](#netlify-web-frontend-only) below — no Dockerfile needed).

**Indexer** (`apps/indexer/Dockerfile`):

- Single-stage: installs deps, runs `ponder start`
- Longer start period (30s) — Ponder needs time to sync initial blocks

## CI/CD (GitHub Actions)

### Deploy Workflow (`.github/workflows/deploy-railway.yml`)

**Trigger:** push to `main`, or run it by hand from the Actions tab (choose `loar`, `mcp-gateway` or `both`).

**Process:**

1. Compare the push with the previous commit to see what changed:
   - Server: `apps/server/`
   - MCP gateway: `apps/mcp/` or `apps/mcp-gateway/`
   - Both: `packages/`, `package.json`, `pnpm-lock.yaml` or `patches/`
2. Deploy each one that changed. If neither did, nothing is deployed.
3. Wait for Railway to report success.
4. Check `/health` on `api.loar.fun` or `mcp.loar.fun`. The run fails if it is not healthy.

It does not wait for CI and does not roll back. If a run fails, see [Rollback](#rollback).

The indexers, storyboard worker and voice pipeline are not part of this workflow.

### Required GitHub Secrets

| Secret          | Description                                                        |
| --------------- | ------------------------------------------------------------------ |
| `RAILWAY_TOKEN` | Railway **project** token for the project's production environment |

If deploys start failing at "Start deployment of this commit", the token was probably revoked or rotated.

### CI Workflow (`.github/workflows/ci.yml`)

Runs on pushes and PRs to `main`. Code Quality (formatting, lint, types, generated docs) runs first, and the other jobs only run if it passes: build, web app, server tests, address registry, indexer validation, smart contracts and a model matrix smoke test.

A newer push to `main` cancels the CI run still in progress for the previous one.

## Netlify (Web Frontend Only)

`netlify.toml` at the repo root deploys **only the web app** as a static site. It deliberately has no `[build]` block — the build command, publish directory, and base are set in the Netlify site dashboard, which is the source of truth for the build; `netlify.toml` only adds things a dashboard-only setup can't express:

- SPA fallback (`/* → /index.html`, 200) so deep links like `/gallery` and `/universe/:id` don't 404 on refresh
- Security headers (HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`)
- Immutable caching for content-hashed files under `/assets`, and no-cache for `/index.html`

Netlify handles the web frontend. The server and indexer are deployed separately, on [Railway](#railway-deployment-production).

Set `VITE_SERVER_URL` and `VITE_PONDER_URL` in Netlify's environment variables to point at your deployed server and indexer.

## Manual Deployment (Without Docker)

If Docker is not available:

### Server

```bash
cd apps/server
npx esbuild src/index.ts --bundle --platform=node --format=esm \
  --outfile=dist/index.js --external:better-sqlite3
node dist/index.js
```

### Web

```bash
cd apps/web
pnpm run build
npx serve -s dist -l 3001
```

### Indexer

```bash
cd apps/indexer
pnpm start
```

## Contract Deployment

Contracts are deployed on **Sepolia testnet** using upgradeable proxy patterns (UUPS + Beacon).

### Revenue Infrastructure (Full Deploy)

```bash
cd apps/contracts
source ../../.env && export PRIVATE_KEY="0x$PRIVATE_KEY"

# Deploy all revenue contracts (implementations + beacons + proxies + factory)
forge script script/DeployRevenue.s.sol \
  --rpc-url "$RPC_11155111" \
  --broadcast \
  --skip "script/Deploy{Protocol,Hook,Locker,Universe}*" \
  --sender 0x116C28e6DCABCa363f83217C712d79DCE168d90e
```

This deploys 28 contracts:

- 5 NFT implementations + 5 UpgradeableBeacons
- 1 RevenueModuleFactory
- 9 UUPS implementations + 9 ERC1967Proxies (initialized)

Broadcast results are saved to `apps/contracts/broadcast/DeployRevenue.s.sol/11155111/run-latest.json`.

### Core Protocol Deploy

```bash
forge script script/DeployProtocol.s.sol --rpc-url $RPC_11155111 --broadcast --verify
```

### After Any Deployment

1. Update `apps/web/src/configs/addresses.ts` with new proxy addresses
2. Run `cd ../.. && pnpm exec wagmi generate` to regenerate TypeScript hooks
3. Update `apps/indexer/ponder.config.ts` if new factory or event sources were added

### Upgrading Deployed Contracts

**UUPS Singletons** (PaymentRouter, RightsRegistry, etc.):

```bash
# Deploy new implementation, then upgrade proxy
forge create src/PaymentRouter.sol:PaymentRouter --rpc-url $RPC_11155111 --private-key $PRIVATE_KEY
cast send <PROXY> "upgradeToAndCall(address,bytes)" <NEW_IMPL> 0x --rpc-url $RPC_11155111 --private-key $PRIVATE_KEY
```

**Beacon NFTs** (CharacterNFT, EpisodeNFT, etc.):

```bash
# Deploy new implementation, then upgrade beacon (all proxies update at once)
forge create src/revenue/CharacterNFT.sol:CharacterNFT --rpc-url $RPC_11155111 --private-key $PRIVATE_KEY
cast send <BEACON> "upgradeTo(address)" <NEW_IMPL> --rpc-url $RPC_11155111 --private-key $PRIVATE_KEY
```

See [contracts.md](./contracts.md) for the full address table and architecture details.

## Environment Injection Per Platform

Each service receives only the secrets it needs. The tables below list the exact vars to configure per platform.

### Netlify (web only)

Set these in **Netlify → Site configuration → Environment variables**. All are `VITE_` prefixed and safe to expose publicly — they are baked into the JS bundle.

| Variable                | Required    | Notes                               |
| ----------------------- | ----------- | ----------------------------------- |
| `VITE_SERVER_URL`       | ✅          | Backend API URL                     |
| `VITE_PONDER_URL`       | recommended | Indexer GraphQL URL                 |
| `VITE_TREASURY_ADDRESS` | recommended | Treasury wallet                     |
| `VITE_FIREBASE_*`       | optional    | Firebase web client config (6 vars) |
| `VITE_ADMIN_ADDRESSES`  | optional    | Comma-separated admin wallets       |

> ⚠ Never add `FIREBASE_SERVICE_ACCOUNT` or any server secret to Netlify — those belong on the server only.

### Server

On Railway, set these in the `loar` service's variables. With Docker, use `env_file` in `docker-compose.yml`. Only the server receives these.

| Variable                                   | Required                 | Notes                                                       |
| ------------------------------------------ | ------------------------ | ----------------------------------------------------------- |
| `SIWE_JWT_SECRET`                          | ✅                       | `openssl rand -hex 32`                                      |
| `FIREBASE_SERVICE_ACCOUNT`                 | ✅ prod                  | Inline JSON string (or use `FIREBASE_SERVICE_ACCOUNT_PATH`) |
| `CORS_ORIGIN`                              | ✅ prod                  | Your public domain                                          |
| `NODE_ENV`                                 | ✅                       | `production`                                                |
| `PORT`                                     | ✅                       | `3000`                                                      |
| `FIREBASE_STORAGE_BUCKET`                  | recommended              | Firebase Storage bucket                                     |
| `ADMIN_WALLET`                             | recommended              | Admin wallet address (`0x...`)                              |
| `PRIVATE_KEY`                              | if on-chain writes       | 64-char hex, no `0x`                                        |
| `FAL_KEY` / `OPENAI_API_KEY` / etc.        | if AI features           | Per-provider API keys                                       |
| `PINATA_JWT` / `LIGHTHOUSE_API_KEY` / etc. | if decentralized storage | Per-provider keys                                           |

See `apps/server/.env.example` for the complete list.

### Indexer

The indexer needs exactly one secret:

| Variable           | Required | Notes                |
| ------------------ | -------- | -------------------- |
| `PONDER_RPC_URL_2` | ✅       | Sepolia RPC endpoint |

### Secret Rotation

Rotating one secret does **not** require rebuilding unrelated services:

| Secret                     | Scope   | Action                                                               |
| -------------------------- | ------- | -------------------------------------------------------------------- |
| `SIWE_JWT_SECRET`          | server  | Restart server — all existing sessions invalidate immediately        |
| `FIREBASE_SERVICE_ACCOUNT` | server  | Restart server                                                       |
| AI keys (`FAL_KEY`, etc.)  | server  | Restart server                                                       |
| `PONDER_RPC_URL_2`         | indexer | Restart indexer only                                                 |
| Any `VITE_*` var           | web     | Update Netlify dashboard → redeploy web                              |
| `PRIVATE_KEY`              | server  | Restart server; update on-chain authorized address if wallet changed |

## Environment Matrix

| Variable           | Local Dev                | Staging                        | Production             |
| ------------------ | ------------------------ | ------------------------------ | ---------------------- |
| `NODE_ENV`         | `development`            | `production`                   | `production`           |
| `CORS_ORIGIN`      | `http://localhost:3001`  | `https://staging.loar.fun`     | `https://loar.fun`     |
| `VITE_SERVER_URL`  | `http://localhost:3000`  | `https://api-staging.loar.fun` | `https://api.loar.fun` |
| `VITE_PONDER_URL`  | `http://localhost:42069` | `https://idx-staging.loar.fun` | `https://idx.loar.fun` |
| `PONDER_RPC_URL_2` | Alchemy free             | Alchemy growth                 | Alchemy growth         |
| Firebase           | Test mode / none         | Test project                   | Production project     |

## Production Checklist

**Server**

- [ ] `NODE_ENV=production`
- [ ] `SIWE_JWT_SECRET` is a secure random 256-bit hex string (`openssl rand -hex 32`)
- [ ] `CORS_ORIGIN` set to production domain
- [ ] `FIREBASE_SERVICE_ACCOUNT` or `FIREBASE_SERVICE_ACCOUNT_PATH` configured
- [ ] AI service keys configured for features in use
- [ ] Storage provider keys configured (`PINATA_JWT`, `LIGHTHOUSE_API_KEY`, etc.)
- [ ] Server starts cleanly — no `❌ Environment validation failed` in logs

**Indexer**

- [ ] `PONDER_RPC_URL_2` uses a production-grade RPC endpoint (paid tier)
- [ ] Indexer starts cleanly — no `❌ Indexer environment validation failed` in logs

**Web (Netlify)**

- [ ] `VITE_SERVER_URL` and `VITE_PONDER_URL` point at production endpoints
- [ ] No server secrets set in Netlify env vars
- [ ] Netlify deployment is live

**Infrastructure**

- [ ] Firestore security rules are locked down (not test mode)
- [ ] Railway services show a successful deployment, with custom domains and certificates active
- [ ] Self-hosted only: containers run with `restart: unless-stopped`, and SSL/TLS is configured for server + indexer
- [ ] Server and indexer health checks return healthy (`/health` on both)

## Rollback

Nothing rolls back automatically. Railway checks `/health` before it switches traffic to a new deployment, so one that never becomes healthy should not replace the running version. A deployment that is healthy but wrong has to be rolled back by hand.

### Server and MCP gateway (Railway)

1. **Fastest:** in Railway, open the service, go to **Deployments**, and choose **Rollback** on the last good deployment.
2. **Then make it stick:** revert the bad PR on `main`. Otherwise the next push that touches the service deploys the bad code again.

Check the result with:

```bash
SERVER_URL=https://api.loar.fun INDEXER_URL=https://idx.loar.fun bash scripts/smoke-test.sh
```

### Web (Netlify)

In Netlify, open **Deploys**, choose the last good deploy and select **Publish deploy**. Then revert the bad PR on `main`.

### Self-hosted Docker

`scripts/rollback.sh` resets the checkout to an earlier commit, rebuilds the containers and runs the smoke tests. It runs `git reset --hard`, so uncommitted changes on that machine are lost.

```bash
# On the server, in the repo folder
ROLLBACK_SHA=<git-sha> bash scripts/rollback.sh
```

Without `ROLLBACK_SHA` it uses the previous commit saved in `.loar-deploy`, which only exists if you deployed with `scripts/deploy-server.sh`. It exits non-zero if the smoke tests still fail afterwards.
