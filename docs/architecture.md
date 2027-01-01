# Architecture

## System Overview

```mermaid
graph TD
    subgraph Frontend
        WEB[Web App<br/>React 18 + Vite<br/>:3001]
    end

    subgraph Backend
        SERVER[API Server<br/>Hono + tRPC<br/>:3000]
        MCP[MCP Server<br/>AI Agent Gateway<br/>stdio]
    end

    subgraph External Services
        FIREBASE[(Firebase<br/>Firestore Only)]
        FAL[Fal AI<br/>Video/Image Generation]
        BYTEDANCE[ByteDance ModelArk<br/>Seedance 2.0 Video]
        GEMINI[Google Gemini<br/>Wiki Generation]
        OPENAI[OpenAI<br/>Storyline Generation]
        PINATA[Pinata<br/>Hot Storage]
        LIGHTHOUSE[Lighthouse<br/>Filecoin/IPFS]
    end

    WEB -->|tRPC over HTTP| SERVER

    SERVER --> FIREBASE
    SERVER --> FAL
    SERVER --> BYTEDANCE
    SERVER --> GEMINI
    SERVER --> OPENAI
    SERVER --> PINATA
    SERVER --> LIGHTHOUSE

    MCP -->|X-API-Key| SERVER
```

### Agent Systems

LOAR supports two agent systems with programmatic access:

| System                 | Type       | Description                                            |
| ---------------------- | ---------- | ------------------------------------------------------ |
| **Talent Agents**      | Human      | Represent creators, broker deals, earn commissions     |
| **AI Agent Pipelines** | Autonomous | Multi-step content creation and universe management    |
| **API Keys**           | Auth       | Programmatic access via `X-API-Key` header             |
| **MCP Server**         | Gateway    | Exposes LOAR as 80+ tools for MCP-compatible AI agents |

See [docs/agents.md](agents.md) for full documentation.

## VLM Subsystem (Vision-Language Model intelligence)

LOAR layers a VLM pipeline over generation + upload + canon to turn passive media into structured story intelligence. Full spec: [docs/prd-vlm-subsystem.md](prd-vlm-subsystem.md).

| Capability                          | Router                                                                  | Notes                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Video/image → canon**             | `vlm.extract.start` / `.status` / `.get`                                | Async Gemini 2.5 Pro extraction into `vlmExtractions/`. Populates `entityProposals` + `sceneIndex`.                          |
| **Entity proposal review**          | `vlm.proposals.{list,accept,reject,merge}`                              | Human-in-loop. Accept creates a real entity via existing `createEntity`.                                                     |
| **Canon consistency check**         | `vlm.canon.check` / `.getConflicts`                                     | Compares extraction vs. universe bible + entities + recent beats. Severity: info/warn/block.                                 |
| **Moderation risk scoring**         | `vlm.moderation.{riskScore,batchRiskScores,requeue,overrideAutoAction}` | Feeds existing `flags` / `contentAuditLog`. High-risk optionally auto-hides.                                                 |
| **Multimodal search**               | `vlm.search.query`                                                      | Lexical over `sceneIndex` tags+captions; optional embeddings: MongoDB (admin switch), else Gemini via `VLM_EMBEDDINGS=true`. |
| **Generation copilot**              | `vlm.copilot.{improvePrompt,extractStyleBible,scoreOutput}`             | Reference-aware prompt coaching + output scoring + moodboard → style pack.                                                   |
| **Trailer / recap / SEO**           | `vlm.recap.generate`                                                    | Chapters, trailer beats, social cuts, title, SEO description, thumbnail suggestions.                                         |
| **Canon proposal draft**            | `vlm.governance.{draftProposal,listDrafts}`                             | Grounded proposals with timestamps + pro/con framing; the owner and team still vote.                                         |
| **Editing graph / continuous film** | `VLM_GRAPH_NODES` (workflows) + `autoplay.*` (daemon)                   | Feature-flagged behind `VLM_CONTINUOUS_FILM=true`. Node primitives: Planner, Judge, Continuity, Stitcher.                    |

### Data flow

```mermaid
graph LR
  GEN[Generation / Upload] --> WORKER[generation.worker]
  WORKER -->|on success| VLMQ[[BullMQ 'vlm']]
  UPLOAD[User-triggered vlm.extract.start] --> VLMQ
  VLMQ --> VLMW[vlm.worker]
  VLMW --> GEMINI[Gemini 2.5 Pro/Flash<br/>+ File API]
  VLMW --> EX[(vlmExtractions)]
  VLMW --> PROP[(entityProposals)]
  VLMW --> SI[(sceneIndex)]
  VLMW --> RISK[(vlmRiskScores)]
  PROP -->|human accept| ENT[(entities)]
  EX --> CANON[canon-check]
  CANON --> CC[(canonConflicts)]
  EX --> GDRAFT[governance.draftProposal]
  GDRAFT --> DRAFTS[(canonProposalDrafts)]
  RISK --> FLAGS[(flags)]
  RISK --> AUDIT[(contentAuditLog)]
  SI --> SEARCH[vlm.search.query]
```

### New Firestore collections

`vlmJobs`, `vlmExtractions`, `entityProposals`, `canonConflicts`, `sceneIndex`, `vlmRiskScores`, `canonProposalDrafts`, `vlmRecaps`, `vlmCopilotScores`, `vlmAutoplayState`.

### Env vars

Server-only (never exposed to browser): `VLM_WORKER_DISABLED`, `VLM_WORKER_CONCURRENCY`, `VLM_AUTO_EXTRACT`, `VLM_AUTO_HIDE_HIGH_RISK`, `VLM_EMBEDDINGS`, `VLM_EXTRACT_PER_USER_PER_HOUR`, `VLM_USER_MONTHLY_USD`, `VLM_CROSS_MODEL`, `CANON_BLOCK_ON_HIGH`, `VLM_CONTINUOUS_FILM`, `VLM_AUTOPLAY_MAX_PER_DAY`, `VLM_AUTOPLAY_BUDGET_USD`, `VLM_AUTOPLAY_REQUIRE_VOTE`. See `.env.example`.

### Frontend surfaces

| Path                                                                                                 | Role                                              |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [`/extract/$jobId`](../apps/web/src/routes/extract.$jobId.tsx)                                       | Poll + render a VLM extraction job                |
| [`/search`](../apps/web/src/routes/search.tsx)                                                       | Multimodal scene search                           |
| [`components/vlm/ExtractionReview.tsx`](../apps/web/src/components/vlm/ExtractionReview.tsx)         | Inline review panel for extractions               |
| [`components/vlm/CanonValidatorBanner.tsx`](../apps/web/src/components/vlm/CanonValidatorBanner.tsx) | Pre-publish consistency banner                    |
| [`components/vlm/RiskBadge.tsx`](../apps/web/src/components/vlm/RiskBadge.tsx)                       | Compact risk chip for content cards + admin queue |

## Cost Tracker & Controls

Admin-only cost attribution layer. Every paid provider call (Fal, ByteDance, Gemini, OpenAI, Meshy, ElevenLabs, Lighthouse) goes through `services/cost-tracker/` which records the USD cost, tags it to a user + universe + job, and aggregates it for the `/admin/cost` dashboard.

| Module                               | Purpose                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| `cost-tracker/record.ts`             | Single entry point — called from every provider adapter after billing.               |
| `cost-tracker/controls.ts`           | Hard daily platform cap + margin target. Read-through cache with admin invalidation. |
| `cost-tracker/alerts.ts`             | Background sweep — Slack + email when margin or cap breached.                        |
| `cost-tracker/top-movers.ts`         | Biggest week-over-week cost shifts by provider and model.                            |
| `cost-tracker/by-model.ts`           | Cost vs. revenue per model; surfaces negative-margin models.                         |
| `cost-tracker/comparison.ts`         | Cost-per-output comparison across providers for the same modality.                   |
| `cost-tracker/trend.ts`              | Daily cost + margin time series for the dashboard chart.                             |
| `cost-tracker/csv-export.ts`         | Admin export for accounting / reconciliation.                                        |
| `jobs/cost-alerts.ts`                | Cron driver for the alert sweep (enable on **ONE replica only**).                    |
| `routers/admin/cost.routes.ts`       | Admin-only tRPC router — dashboard queries + controls mutations.                     |
| `routes/admin-cost.ts`               | Hono HTTP route: CSV export endpoint (admin-only, same auth middleware).             |
| `apps/web/src/routes/admin/cost.tsx` | Admin dashboard: margin gauges, top movers, by-model breakdown, CSV export.          |

Hard cap behaviour: when today's platform spend reaches `COST_DAILY_PLATFORM_CAP_USD`, every paid provider call fails fast with `CostCapExceededError` until day rollover or an admin raises the cap via `admin.cost.controls.update`.

## Webhooks

Outbound webhook delivery for external integrations (agents, partner integrations, analytics sinks).

- **Enqueue**: server code calls `enqueueWebhook({url, payload, eventType})` from [apps/server/src/lib/webhooks.ts](../apps/server/src/lib/webhooks.ts).
- **Worker**: [apps/server/src/workers/webhook.worker.ts](../apps/server/src/workers/webhook.worker.ts) consumes the BullMQ `webhook` queue with `WEBHOOK_WORKER_CONCURRENCY` parallel deliveries, HMAC-signs the body, retries with exponential backoff.
- **Signing**: `X-Loar-Signature: sha256=<hex>` over `${X-Loar-Timestamp}.${body}` using `WEBHOOK_SIGNING_SECRET`. Receivers reject requests older than 5 minutes to defeat replay.
- **Fail-open dev**: without `WEBHOOK_SIGNING_SECRET`, `enqueueWebhook()` silently skips so local dev isn't blocked.

## CSAM / Hash-Matching (fingerprint service)

Every image upload is scanned before it can be pinned to IPFS. See [apps/server/src/services/fingerprint/](../apps/server/src/services/fingerprint/).

1. Local perceptual hash (pHash) → match against known-bad local hash list.
2. External provider (PhotoDNA and/or Hive AI) for canonical industry-standard CSAM matching.
3. Hit → block upload, write `contentAuditLog` entry, no content ever reaches IPFS.

At least one external provider (`PHOTODNA_*` or `HIVE_API_KEY`) is required in production. Without one, only step 1 runs.

## Mobile App (apps/mobile)

LOAR ships a React Native client alongside the web SPA. It reuses the same server contract (tRPC and the same session tokens), so accounts, universes and credits are shared between web and mobile.

| Layer             | Choice                                                                                                                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime**       | Expo 52 (iOS + Android), JS engine: Hermes                                                                                                                                                                                                                                                    |
| **Bundle**        | Production Hermes bytecode builds end-to-end (~16.6MB `.hbc`, 7083 modules). Metro serializer rewrites `import.meta.<x>` → `(undefined)` because Hermes refuses `import.meta` and `brotli_wasm` ships it in its published ESM                                                                 |
| **Sign-in**       | Email code, phone and password, or Google, through the same `/auth/*` routes as the web                                                                                                                                                                                                       |
| **Observability** | `@sentry/react-native` scaffold wired via side-effect import from [app/\_layout.tsx](../apps/mobile/app/_layout.tsx) → [src/lib/sentry.ts](../apps/mobile/src/lib/sentry.ts). Captures JS-layer crashes today; native (iOS/Android) crash capture requires `expo prebuild` + a native rebuild |

## Authentication Flow

```mermaid
sequenceDiagram
    participant User
    participant Web as Web App
    participant Server as API Server
    participant Sender as Resend

    User->>Web: Enter email
    Web->>Server: POST /auth/email/start
    Server->>Sender: Send a 6-digit code
    User->>Web: Enter the code
    Web->>Server: POST /auth/email/verify
    Server->>Server: Find or create the account, issue a session token
    Server-->>Web: Session cookie + account ID

    Note over Web,Server: Phone: POST /auth/phone/signup or /auth/phone/login with a password
    Note over Web,Server: Google: POST /auth/google with the Google ID token
    Note over Web,Server: Mobile sends the token as Authorization: Bearer
```

An account ID is `0x` followed by 40 hex characters. It is a random identifier, not a wallet; the format is kept because accounts and universes made before the web2 move already use it. `GET /auth/methods` says which sign-in methods the server offers. An email and a phone number open separate accounts.

Phone numbers are not verified: LOAR sends no texts, so a number is only a login name. That is why phone accounts get no welcome credits. Passwords are hashed with scrypt, and guesses are capped per number. A forgotten password can only be reset through the recovery email. New accounts must give one at sign-up and confirm it with a code; anyone signed in can add or change theirs at `/settings/recovery` with their password and a code.

Some names still say "siwe" (`SIWE_JWT_SECRET`, the `siwe-session` cookie). They only name the session now; renaming them would sign everyone out.

### Key Auth Files

| File                              | Role                                                       |
| --------------------------------- | ---------------------------------------------------------- |
| `apps/web/src/lib/wallet-auth.ts` | `useWalletAuth()` hook: sign in, sign out, current account |
| `apps/web/src/utils/trpc.ts`      | tRPC client, sends the session with each request           |
| `apps/server/src/routes/login.ts` | Email, phone and Google sign-in routes                     |
| `apps/server/src/lib/accounts.ts` | Finds or creates the account for an email or phone number  |
| `apps/server/src/lib/session.ts`  | Session token signing, checking, refresh and revocation    |
| `apps/server/src/lib/auth.ts`     | `verifyAuth()`: session token or API key                   |
| `apps/server/src/lib/apiKeys.ts`  | API key creation, checking, rate limits                    |
| `apps/server/src/lib/context.ts`  | `createContext()`: sets `ctx.user`                         |
| `apps/server/src/lib/trpc.ts`     | `publicProcedure`, `protectedProcedure`, admin procedures  |

### Access Control

- **`publicProcedure`** — No authentication required. Used for read-only queries.
- **`protectedProcedure`** — Requires a session token or valid API key. Rejects with UNAUTHORIZED if `ctx.user` is null.
- **API Key auth** — `X-API-Key: loar_...` header. Keys are SHA-256 hashed, rate-limited, and scoped with permissions. See `apps/server/src/lib/apiKeys.ts`.

## Server Architecture

**Entry point:** `apps/server/src/index.ts`

The server uses [Hono](https://hono.dev/) as the HTTP framework with middleware:

1. **Logger** — Request/response logging
2. **CORS** — Origin restricted to `CORS_ORIGIN` env var
3. **Image routes** — `GET /images/*` serves stored images
4. **Filecoin route** — `GET /api/filecoin/:pieceCid` streams content from Filecoin
5. **tRPC** — `POST /trpc/*` handles all tRPC procedures
6. **Health** — `GET /` returns "OK", `GET /health` returns JSON status

### tRPC Router Tree

```
appRouter (main routers)
├── healthCheck              (query, public)
├── privateData              (query, protected)
├── admin                    (sub-router) — platform configuration
├── aiAgents                 (sub-router) — AI agent management
├── aiPipelines              (sub-router) — AI agent pipeline execution
├── analytics                (sub-router) — views, engagement, trending
├── apiKeys                  (sub-router) — API key management
├── content                  (sub-router) — user content, wiki/lore generation
├── credits                  (sub-router) — credit packages and balances
├── entities                 (sub-router) — characters, locations, items (10+ kinds)
├── feed                     (sub-router) — content feed
├── gallery                  (sub-router) — universe galleries
├── generation               (sub-router) — AI video with smart routing + billing
├── listings                 (sub-router) — content listings
├── marketplace              (sub-router) — canon submissions, voting
├── media                    (sub-router) — media management
├── moderation               (sub-router) — content moderation
├── platformSubscriptions    (sub-router) — platform-level subscriptions
├── player                   (sub-router) — narrative player/gameplay
├── portfolio                (sub-router) — user portfolio
├── pricing                  (sub-router) — pricing tiers
├── privateSection           (sub-router) — private/gated content
├── profiles                 (sub-router) — user profiles and discovery
├── quests                   (sub-router) — quest system, daily check-ins, affiliates
├── sandbox                  (sub-router) — draft creations
├── social                   (sub-router) — social features
├── storage                  (sub-router) — decentralized storage
├── studio                   (sub-router) — entity asset pack orchestrator
├── subscriptions            (sub-router) — universe subscription tiers
├── talentAgents             (sub-router) — talent agent management
├── universeGenConfig        (sub-router) — per-universe AI generation config
├── universes                (sub-router) — CRUD, team, treasury
├── universeTeam             (sub-router) — universe team management
├── universeTreasury         (sub-router) — treasury operations
├── universeStyle            (sub-router) — universe style customization
├── cast                     (sub-router) — cast/actor management
├── sceneControls            (sub-router) — scene editor controls
├── voice                    (sub-router) — TTS, voice cloning, sound effects
├── audio                    (sub-router) — music generation
├── threed                   (sub-router) — 3D asset generation (Meshy)
├── storyboard3d             (sub-router) — Prompt to 3D storyboard panels + .blend (apps/storyboard-worker)
├── characterPipeline        (sub-router) — character generation pipeline
├── lora                     (sub-router) — LoRA fine-tuning
├── lipsync                  (sub-router) — lip-sync video generation
├── cutdown                  (sub-router) — video editing pipeline
├── image                    (sub-router) — AI image generation (21 models)
├── wiki                     (sub-router) — wiki generation + character analysis
├── comments                 (sub-router) — threaded comments
├── notifications            (sub-router) — push/email notifications
└── collaboration            (sub-router) — multi-creator collaboration
```

### Services

| Service    | File                 | External API          | Purpose                             |
| ---------- | -------------------- | --------------------- | ----------------------------------- |
| Fal AI     | `services/fal.ts`    | fal.ai                | Image and video generation          |
| Gemini     | `services/gemini.ts` | Google Gemini 2.5 Pro | Wiki generation from video analysis |
| Wikia      | `services/wikia.ts`  | OpenAI                | Storyline generation                |
| Pinata     | `services/storage/`  | Pinata                | IPFS pinning (primary hot storage)  |
| Lighthouse | `services/storage/`  | Lighthouse            | Filecoin permanent storage          |

_Storage providers are managed by `StorageManager` with priority-based fallback._

### Observability & Product Analytics

| Layer               | Tool                                       | Purpose                                                                                                             |
| ------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Error tracking      | Sentry (server + web + mobile)             | Exception capture, release tagging via `VITE_RELEASE` / `EXPO_PUBLIC_RELEASE`.                                      |
| Infra metrics       | Prometheus `/metrics` + Grafana            | HTTP, AI generation, storage, credits, auth counters + queue/breaker gauges. Bearer token via `METRICS_AUTH_TOKEN`. |
| Product analytics   | PostHog (server + web + mobile)            | Autocapture + explicit events (`auth:login_succeeded`, `generation:admitted`, `credits:purchase_completed`, etc.).  |
| Ops alerts          | Slack incoming webhook                     | Kill-switch flips, abuse flags, cost-cap breach.                                                                    |
| Kill switch & quota | `platformConfig` Firestore doc + abuse job | Per-feature kill switches + monthly spend caps + auto-flagging.                                                     |

PostHog docs: [docs/analytics.md](analytics.md). Event catalogue and privacy posture live there.

## Web Architecture

**Entry point:** `apps/web/src/main.tsx`

| Layer          | Technology               | Purpose                                                                                                                |
| -------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Bundler        | Vite                     | Dev server (port 3001), build                                                                                          |
| Routing        | TanStack Router          | File-based routing (`src/routes/`)                                                                                     |
| Data Fetching  | TanStack Query + tRPC    | Server state management                                                                                                |
| Auth           | Email, phone or Google   | Session cookie issued by the API server                                                                                |
| UI             | Tailwind CSS + shadcn/ui | Component library                                                                                                      |
| Flow Editor    | ReactFlow                | Narrative node visualization with MiniMap, search, undo/redo, auto-layout, keyboard shortcuts, fullscreen, edge labels |
| Scene Controls | Custom panels            | Camera, style, VFX presets, cast assignment, motion brush, keyframe handoff                                            |
| Audio/3D       | ElevenLabs + Meshy       | Voice, music, sound effects, 3D assets                                                                                 |

### IPFS Gateway Resolution & Fallback

Gallery thumbnails, posters, and any other media stored on IPFS are routed through a small client-side resolver chain so a single 403 from a busy gateway doesn't surface as a broken thumbnail.

- **`resolveIpfsUrl(url)`** ([`apps/web/src/utils/ipfs-url.ts`](../apps/web/src/utils/ipfs-url.ts)) — converts `ipfs://CID/path` and known gateway URLs to the configured Pinata gateway (`VITE_PINATA_GATEWAY_URL`). If the configured gateway is a dedicated `*.mypinata.cloud` host, the synchronous helper falls back to `gateway.pinata.cloud` (dedicated gateways need server-signed URLs — see `resolveIpfsUrlAsync` for that path).
- **`getIpfsUrlCandidates(url)` / `getNextIpfsFallback(url)`** — produce the public fallback chain: `gateway.pinata.cloud` → `w3s.link` → `ipfs.io` → `dweb.link`.
- **`installGlobalIpfsFallback()`** ([`apps/web/src/utils/install-ipfs-fallback.ts`](../apps/web/src/utils/install-ipfs-fallback.ts), called from `main.tsx`) — registers a capture-phase `error` listener on `document` for `<img>`, `<video>`, and `<source>`. On failure it rotates `src` to the next gateway (max 4 hops, tracked via `data-ipfs-hops`) and calls `event.stopImmediatePropagation()` so element-level `onError` handlers (e.g. `ContentCard`'s placeholder swap) only fire after the chain is exhausted. Without that stop, React's `onError` would clobber the new gateway URL on the same error event and the fallback would never get a chance to load.

Components rendering media should call `resolveIpfsUrl()` on the source up front and rely on the global handler for retry — they don't need to subscribe to the fallback chain themselves.

### Environment Variable Loading

The web app reads env vars from the root `.env` file via Vite's `envDir` config in `vite.config.ts`. Only variables prefixed with `VITE_` are exposed to the browser.
