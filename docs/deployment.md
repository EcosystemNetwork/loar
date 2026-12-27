# Deployment Guide

## Canonical Deployment Path

The stack is split across two deployment targets by design:

| Layer            | Platform                          | Why                                                                                                |
| ---------------- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Web frontend** | **Netlify**                       | Static SPA — global CDN, automatic HTTPS, git-push deploys, `VITE_*` env vars managed in dashboard |
| **Server**       | **Railway** or **Docker Compose** | Stateful persistent processes — need Firebase Admin, queues, restart policies                      |
| **Mobile**       | **Expo (EAS)**                    | iOS + Android builds via `eas build` / `eas submit`                                                |

## Architecture

| Service  | Dockerfile               | Port | Health Check  | Platform      |
| -------- | ------------------------ | ---- | ------------- | ------------- |
| `server` | `apps/server/Dockerfile` | 3000 | `GET /health` | Docker (VPS)  |
| `worker` | `apps/server/Dockerfile` | —    | Process state | Docker (VPS)  |
| `web`    | —                        | —    | —             | Netlify (CDN) |

The server and generation worker connect via the `loar-network` bridge network. The API exposes Redis and queue status through `GET /health`; the standalone worker is supervised by its container process.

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
```

## Railway Deployment (Recommended)

Railway auto-deploys from GitHub and manages containers, networking, and HTTPS for you.

### Setup

1. Create a [Railway](https://railway.com) project and connect your GitHub repo
2. Add a **Redis** database: "+ New" → "Database" → "Add Redis". Railway exposes it as reference variable `${{Redis.REDIS_URL}}`.
3. Add two services from the same repo:

**Service 1: loar-server**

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
| `REDIS_URL`                  | Yes      | Set to `${{Redis.REDIS_URL}}` (reference). Without it, generation jobs run inline and time out |
| `GENERATION_WORKER_DISABLED` | Yes      | `true`; generation jobs are consumed by the dedicated worker service                           |
| AI keys, storage keys        | Optional | Features degrade gracefully without these                                                      |

**Service 2: loar-generation-worker**

- Root directory: `apps/server`
- Config file: `apps/server/railway.worker.toml`
  - Railway does **not** auto-discover non-default `.toml` files. In the service settings, under Build & Deploy, set **Config File** to `apps/server/railway.worker.toml`.
- Do not expose a public domain or configure an HTTP health-check path
- Copy the server's Firebase, AI provider, storage, and `REDIS_URL` variables into this service
- Set `WORKER_CONCURRENCY` to the number of generation jobs this replica may process concurrently (default `5`)
- Scale this service independently; total concurrency is replicas × `WORKER_CONCURRENCY`

### Custom Domains

In Railway, add custom domains to each service:

- `api.loar.fun` → server service

Then update Netlify env vars:

- `VITE_SERVER_URL` = `https://api.loar.fun`

---

## Docker Deployment (Staging & Production)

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
make rollback         # roll back to previous SHA (reads .loar-deploy)
```

### Environment Variables in Docker

- **Server**: `.env` is injected at runtime via `env_file` in `docker-compose.yml`
- **Web**: `VITE_*` variables are baked at build time by Vite. On Netlify, set them in the site dashboard — Netlify rebuilds on every push automatically.

### Health Checks

All services expose health endpoints. Docker checks them every 30s and restarts unresponsive containers.

```bash
# Manual verification
curl http://localhost:3000/health   # Server — returns JSON with status, uptime, env
# Web health is monitored by Netlify (dashboard → Deploys)
```

### Build Details

**Server** (`apps/server/Dockerfile`):

- Multi-stage: builder (esbuild bundle) → production (runtime only)
- Bundles to single ESM file, excludes `better-sqlite3` (native module)
- Production image: `node:20-alpine` + `curl` (for healthcheck)

**Web**: deployed via Netlify (see [Netlify section](#netlify-web-frontend-only) below — no Dockerfile needed).

## CI/CD (GitHub Actions)

### Deploy Workflow (`.github/workflows/deploy-railway.yml`)

**Trigger:** Push to `main`. Deploys the server and the MCP gateway to Railway when their files changed, then checks `/health`. It needs the `RAILWAY_TOKEN` secret (a Railway project token).

There is no automatic VPS deploy. On a VPS, `scripts/rollback.sh` reads the previous commit from `.loar-deploy`.

### CI Workflow (`.github/workflows/ci.yml`)

Runs on every push/PR to `main`:

1. **Quality**: format check → lint → type check
2. **Build**: full Turbo build
3. **Tests**: server and web unit tests

## Netlify (Web Frontend Only)

`netlify.toml` at the repo root deploys **only the web app** as a static site. It deliberately has no `[build]` block — the build command, publish directory, and base are set in the Netlify site dashboard, which is the source of truth for the build; `netlify.toml` only adds things a dashboard-only setup can't express:

- SPA fallback (`/* → /index.html`, 200) so deep links like `/gallery` and `/universe/:id` don't 404 on refresh
- Security headers (HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`)
- Immutable caching for content-hashed files under `/assets`, and no-cache for `/index.html`

Netlify handles the web frontend. The server must be deployed separately (Docker on a VPS, Railway, Fly.io, etc.).

Set `VITE_SERVER_URL` in Netlify's environment variables to point at your deployed server.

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

## Environment Injection Per Platform

Each service receives only the secrets it needs. The tables below list the exact vars to configure per platform.

### Netlify (web only)

Set these in **Netlify → Site configuration → Environment variables**. All are `VITE_` prefixed and safe to expose publicly — they are baked into the JS bundle.

| Variable               | Required | Notes                               |
| ---------------------- | -------- | ----------------------------------- |
| `VITE_SERVER_URL`      | ✅       | Backend API URL                     |
| `VITE_FIREBASE_*`      | optional | Firebase web client config (6 vars) |
| `VITE_ADMIN_ADDRESSES` | optional | Comma-separated admin account IDs   |

> ⚠ Never add `FIREBASE_SERVICE_ACCOUNT` or any server secret to Netlify — those belong on the server only.

### Docker / VPS (server)

Inject via `env_file` in `docker-compose.yml` or runtime environment. Only the server container receives these.

| Variable                                   | Required                 | Notes                                                       |
| ------------------------------------------ | ------------------------ | ----------------------------------------------------------- |
| `SIWE_JWT_SECRET`                          | ✅                       | `openssl rand -hex 32`                                      |
| `FIREBASE_SERVICE_ACCOUNT`                 | ✅ prod                  | Inline JSON string (or use `FIREBASE_SERVICE_ACCOUNT_PATH`) |
| `CORS_ORIGIN`                              | ✅ prod                  | Your public domain                                          |
| `NODE_ENV`                                 | ✅                       | `production`                                                |
| `PORT`                                     | ✅                       | `3000`                                                      |
| `FIREBASE_STORAGE_BUCKET`                  | recommended              | Firebase Storage bucket                                     |
| `ADMIN_WALLET`                             | recommended              | Admin account ID (`0x...`)                                  |
| `FAL_KEY` / `OPENAI_API_KEY` / etc.        | if AI features           | Per-provider API keys                                       |
| `PINATA_JWT` / `LIGHTHOUSE_API_KEY` / etc. | if decentralized storage | Per-provider keys                                           |

See `apps/server/.env.example` for the complete list.

### Secret Rotation

Rotating one secret does **not** require rebuilding unrelated services:

| Secret                     | Scope  | Action                                                        |
| -------------------------- | ------ | ------------------------------------------------------------- |
| `SIWE_JWT_SECRET`          | server | Restart server — all existing sessions invalidate immediately |
| `FIREBASE_SERVICE_ACCOUNT` | server | Restart server                                                |
| AI keys (`FAL_KEY`, etc.)  | server | Restart server                                                |
| Any `VITE_*` var           | web    | Update Netlify dashboard → redeploy web                       |

## Environment Matrix

| Variable          | Local Dev               | Staging                        | Production             |
| ----------------- | ----------------------- | ------------------------------ | ---------------------- |
| `NODE_ENV`        | `development`           | `production`                   | `production`           |
| `CORS_ORIGIN`     | `http://localhost:3001` | `https://staging.loar.fun`     | `https://loar.fun`     |
| `VITE_SERVER_URL` | `http://localhost:3000` | `https://api-staging.loar.fun` | `https://api.loar.fun` |
| Firebase          | Test mode / none        | Test project                   | Production project     |

## Production Checklist

**Server (Docker / VPS)**

- [ ] `NODE_ENV=production`
- [ ] `SIWE_JWT_SECRET` is a secure random 256-bit hex string (`openssl rand -hex 32`)
- [ ] `CORS_ORIGIN` set to production domain
- [ ] `FIREBASE_SERVICE_ACCOUNT` or `FIREBASE_SERVICE_ACCOUNT_PATH` configured
- [ ] AI service keys configured for features in use
- [ ] Storage provider keys configured (`PINATA_JWT`, `LIGHTHOUSE_API_KEY`, etc.)
- [ ] Server starts cleanly — no `❌ Environment validation failed` in logs

**Web (Netlify)**

- [ ] `VITE_SERVER_URL` points at the production API
- [ ] No server secrets set in Netlify env vars
- [ ] Netlify deployment is live

**Infrastructure**

- [ ] Firestore security rules are locked down (not test mode)
- [ ] Docker containers running with `restart: unless-stopped`
- [ ] SSL/TLS termination configured for the server
- [ ] `/health` on the server returns healthy

## Rollback

If you need to roll back outside the pipeline:

```bash
# SSH into server
cd $WORK_DIR

# Option A — use the rollback script (reads .loar-deploy for the previous SHA)
bash scripts/rollback.sh

# Option B — explicit SHA
ROLLBACK_SHA=<git-sha> bash scripts/rollback.sh

# Option C — manual steps
git log --oneline -5            # find target commit
git reset --hard <good-commit>
docker compose build && docker compose up -d
bash scripts/smoke-test.sh      # verify
```

The rollback script runs smoke tests after restoring the previous image and exits non-zero if they still fail, so you know immediately if the previous state is also broken.

To restore from a specific tag/branch:

```bash
git checkout main
git reset --hard <good-commit>
docker compose build && docker compose up -d
```
