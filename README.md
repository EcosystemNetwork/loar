# LOAR: Narrative Control Suite

<div align="center">

![LOAR Banner](apps/web/public/loarIconTextLogo.png)

### _Create AI-powered cinematic universes._

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![pnpm 9.15.0](https://img.shields.io/badge/pnpm-9.15.0-orange)](https://pnpm.io/)
[![Node 18+](https://img.shields.io/badge/Node.js-18%2B-green)](https://nodejs.org/)

**[Website](https://loar.fun)** · **[Telegram](https://t.me/+AXD-XK8SVvw5MTIx)** · **[X / Twitter](https://x.com/LOAR_FUN)**

</div>

<!-- readme-reviewed: efea6205f7c2 -->

> **Last updated:** December 27, 2026 | **Status:** Alpha. LOAR is a **multi-modal AI creation suite** — video, image, audio, 3D, and language models (230+ models, 15 providers) — for building shared story universes. Sign in with an email, a phone number or Google.

---

## Links & Community

| Link            | URL                                                      |
| --------------- | -------------------------------------------------------- |
| **Website**     | [LOAR.FUN](https://loar.fun)                             |
| **Telegram**    | [t.me/+AXD-XK8SVvw5MTIx](https://t.me/+AXD-XK8SVvw5MTIx) |
| **X / Twitter** | [@LOAR_FUN](https://x.com/LOAR_FUN)                      |

> The earlier Ethereum and Solana version of LOAR (contracts, programs, indexers, wallet sign-in) is kept on the [`archive/web3`](https://github.com/EcosystemNetwork/loar/tree/archive/web3) branch. None of it runs in production.

---

## What is LOAR?

LOAR is a platform where creators build cinematic universes with a **full multi-modal AI stack**:

- **Video** — Veo 3.1, Sora 2, Kling, Seedance 2, Wan 2.5/2.7, PixVerse V6, Runway Gen-3, LTX, HunYuan, CogVideoX, ViduQ1, MiniMax Hailuo, Pollo (60+ video models)
- **Image** — FLUX, Imagen 4, Nano Banana, Recraft V4, Ideogram V3, Seedream V5, GPT Image, Qwen Image, GLM Image, Grok Imagine (30+ image models)
- **Audio** — ElevenLabs (voice clone / design / dubbing), Deepgram (default voice and captions), stable-audio, MusicGen, Kokoro TTS, seed-tts, Whisper
- **3D** — Meshy 4/5/6 (text/image-to-3D, auto-rig, animation), Tripo3D
- **Language** — Gemini 2.5, Claude, GPT-4o-mini, GLM (wiki, lore, storyline, agents, VLM continuity)

**Smart Auto** routes each generation across **230+ models from 15 providers** by quality / speed / cost, with deterministic fallback and a manual model dropdown on every form. No single model is the default — see the full [AI Models](#ai-models) catalog.

On top of that: a visual timeline for branching stories, a wiki for every character, place and rule, team roles, and an API that lets games and other apps use a universe.

**Live demo:** [loar.fun](https://loar.fun)

### Where things are stored

| Layer                                            | Where                                 | Why                                                      |
| ------------------------------------------------ | ------------------------------------- | -------------------------------------------------------- |
| **Accounts, universes, episodes, wiki, credits** | Firestore                             | Fast reads, live updates, editable by the creator        |
| **Media files (video, images, audio, 3D)**       | Pinata (IPFS) + Lighthouse (Filecoin) | Addressed by content hash, stored in more than one place |
| **Generation, moderation, payments**             | API server (Hono/tRPC)                | Keeps provider keys off the client                       |

---

## AI Models

LOAR routes **230+ models from 15 providers** — fal AI (the bulk), Google, OpenAI, ByteDance, ElevenLabs, Deepgram, Cartesia, Groq, AssemblyAI, Z.AI (BYOK), MiniMax, Pollo, Meshy, Tripo3D, SambaNova — spanning video, image, audio, 3D, editing, and language. Creators can also run some models free on [their own GPU](docs/own-gpu.md). The counts cover models that are switched on in the registries; the tables below list the main families. **Smart Auto** picks a model per generation by quality / speed / cost preference with deterministic fallback; every generation form also exposes a manual model dropdown. BYOK models appear once the user adds their own provider key at [/settings/api-keys](apps/web/src/routes/settings.api-keys.tsx).

Full call-site inventory: [docs/ai-models.md](docs/ai-models.md). Per-model USD cost, price, and credit cost: [docs/pricing.md](docs/pricing.md).

### Video (60+ video models)

| Family                | Variants                                                        | Provider         | Tier     |
| --------------------- | --------------------------------------------------------------- | ---------------- | -------- |
| **Veo 3.1**           | full / lite / std × t2v / i2v (6 IDs)                           | Google           | Premium  |
| **Sora 2**            | sora2 t2v / i2v, sora2-pro t2v / i2v                            | OpenAI           | Premium  |
| **Kling**             | kling t2v / i2v, kling3-i2v, kling-video-v3, v2.5 turbo / pro   | Kuaishou         | Standard |
| **Seedance 2**        | t2v, i2v, fast-t2v, fast-i2v, ref, fast-ref                     | ByteDance        | Standard |
| **Wan**               | wan 2.5 t2v / i2v, wan 2.7 t2v / i2v                            | Alibaba          | Standard |
| **PixVerse V6**       | t2v, i2v                                                        | PixVerse         | Standard |
| **Runway Gen-3**      | runway-gen3                                                     | Runway           | Standard |
| **LTX**               | ltx-video                                                       | Lightricks       | Budget   |
| **HunYuan**           | hunyuan                                                         | Tencent          | Budget   |
| **CogVideoX**         | cogvideox, cogvideox-3                                          | Zhipu            | Budget   |
| **ViduQ1**            | viduq1 t2v / i2v                                                | Vidu (Z.AI BYOK) | Standard |
| **MiniMax Hailuo**    | hailuo-02 t2v / i2v                                             | MiniMax          | Standard |
| **Pollo**             | pollo-v2 / v2.5, plus Kling, Veo, Seedance and others via Pollo | Pollo            | Standard |
| **Wan / LTX (local)** | Runs on the creator's own GPU                                   | ComfyUI          | Free     |

### Image (30+ image models)

| Family                            | Variants                                                | Provider       | Tier     |
| --------------------------------- | ------------------------------------------------------- | -------------- | -------- |
| **FLUX**                          | schnell, dev, pro, 1.1 Pro, 2 Pro, kontext-pro, inpaint | BFL            | All      |
| **Imagen 4**                      | 4.0 standard, 4.0 ultra, 4.0 fast                       | Google Vertex  | Premium  |
| **Nano Banana**                   | nano-banana, nano-banana-2, nano-banana-pro             | fal            | Budget   |
| **Recraft V4**                    | recraft-v4                                              | Recraft        | Standard |
| **Ideogram V3**                   | ideogram-v3                                             | Ideogram       | Standard |
| **Seedream V5**                   | seedream-v5, seedream-5-direct                          | ByteDance      | Standard |
| **GPT Image**                     | gpt-image                                               | OpenAI         | Standard |
| **Qwen Image**                    | qwen-image                                              | Alibaba (BYOK) | Standard |
| **GLM Image**                     | glm-image                                               | Z.AI (BYOK)    | Standard |
| **Grok Imagine**                  | grok-imagine-image, grok-imagine-edit                   | xAI via fal    | Standard |
| **FLUX.2 klein, Z-Image (local)** | Runs on the creator's own GPU                           | ComfyUI        | Free     |

### Audio

| Model                             | Provider          | Purpose                                                             |
| --------------------------------- | ----------------- | ------------------------------------------------------------------- |
| **stable-audio**                  | Stability via fal | Episode theme / ambient music                                       |
| **MusicGen Large + Stereo Large** | Meta via fal      | Long-form music generation                                          |
| **ElevenLabs voices**             | ElevenLabs        | Dialogue, voice cloning (IVC), voice design, dubbing                |
| **Deepgram Aura-2 / Nova-3**      | Deepgram          | Default Standard voice (TTS) and default captions                   |
| **Cartesia Sonic / Ink**          | Cartesia (BYOK)   | Voices, dubbing and captions; off until switched on at `/admin/ops` |
| **Kokoro TTS**                    | Kokoro via fal    | Cheap, consistent character voice samples                           |
| **seed-tts-1.0**                  | ByteDance         | Alternate TTS path                                                  |
| **Whisper**                       | OpenAI via fal    | Alternate caption transcription (SRT / VTT)                         |

### 3D

| Model               | Provider | Purpose                                                       |
| ------------------- | -------- | ------------------------------------------------------------- |
| **Meshy 4 / 5 / 6** | Meshy    | Text-to-3D, image-to-3D, humanoid auto-rig, animation library |
| **Tripo3D**         | Tripo    | Non-humanoid auto-rig (quadruped, avian, aquatic, etc.)       |

### Language models / agents

| Family          | IDs                             | Provider    | Purpose                                              |
| --------------- | ------------------------------- | ----------- | ---------------------------------------------------- |
| **Gemini 2.5**  | 2.5 Pro, 2.5 Flash              | Google      | VLM continuity subsystem, wiki + lore generation     |
| **GPT-4o-mini** | gpt-4o-mini                     | OpenAI      | Storyline / wiki narrative generation                |
| **GLM**         | glm-4.7, glm-5.1, glm-5-turbo   | Z.AI (BYOK) | Chat / reasoning / worldbuilding                     |
| **Claude**      | Opus 4.x, Sonnet 4.x, Haiku 4.x | Anthropic   | Claude Agent SDK pathway + platform editorial agents |

---

## Honest Feature Status

We classify every feature by what actually works end-to-end today, not what has backend code or UI shells.

### LIVE (Working end-to-end)

| Feature                                | What Works Today                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sign-in**                            | A 6-digit code by email, a phone number and password, or Google. The server issues a session token                                                                                                                                                                                                                                                               |
| **Universe Creation**                  | Name it, add art, and open the editor. Free accounts can create 3 universes (`FREE_UNIVERSE_LIMIT`); any paid plan removes the limit                                                                                                                                                                                                                             |
| **Narrative Timeline Editor**          | ReactFlow-based visual story builder with MiniMap, node search (Ctrl+K), undo/redo (Ctrl+Z), auto-layout, keyboard shortcuts, fullscreen mode, edge labels (Canon/Branch), and zoom controls. Tree layout positions nodes by depth and subtree size                                                                                                              |
| **AI Video Generation**                | 60+ video models (Veo 3.1, Sora 2, Kling, Seedance 2.0, Wan 2.5/2.7, PixVerse V6, Runway Gen-3, LTX, HunYuan, CogVideoX, ViduQ1, Hailuo, Pollo) via fal AI, provider APIs and Z.AI BYOK. 1-60s duration                                                                                                                                                          |
| **AI Image Generation**                | 30+ image models (FLUX schnell/dev/pro/1.1 Pro/2 Pro/kontext-pro, Imagen 4.0 std/ultra/fast, Nano Banana 1/2/Pro, Recraft V4, Ideogram V3, Seedream V5, GPT Image, Qwen Image, GLM Image) via fal AI + Google Vertex + ByteDance direct                                                                                                                          |
| **Model Routing (Smart Auto)**         | Auto-selects best model by quality/speed/cost. Manual override available. 230+ models across video / image / audio / 3D / LLM, cost tracked per generation. Full inventory: [docs/ai-models.md](docs/ai-models.md)                                                                                                                                               |
| **Quest & Affiliate System**           | Earn credits for onboarding, engagement, social, and power-user actions. The Feature Tour at `/quests` links to each part of LOAR and pays once the server sees it used. Referral tracking with rewards                                                                                                                                                          |
| **AI Wiki Generation**                 | Gemini-powered character analysis, storyline generation, video-to-wiki extraction                                                                                                                                                                                                                                                                                |
| **Decentralized Storage**              | Multi-provider fallback: Pinata > Lighthouse/Filecoin > Firebase                                                                                                                                                                                                                                                                                                 |
| **Credit Purchases**                   | 1 credit = $0.01; a job costs provider price × 1.35. Buying is off: no payment provider is connected. See [docs/credits.md](docs/credits.md)                                                                                                                                                                                                                     |
| **Creator Profiles**                   | Username, bio, themes (5 options), social links, privacy controls, public portfolios                                                                                                                                                                                                                                                                             |
| **Content Upload**                     | IP classification (Fan vs Creator-Owned vs Rights-Cleared), copyright declarations, license selection                                                                                                                                                                                                                                                            |
| **Content Discovery**                  | Search/filter by classification, media type, tags. Creator gallery + content feed. Site-wide pages (home, `/discover`, `/videos`, `/wiki`) show approved work only: universes featured by an admin or owned by one, and items an admin pins                                                                                                                      |
| **Character Wiki**                     | Browse, search, filter characters by collection/traits. Individual character pages                                                                                                                                                                                                                                                                               |
| **AI Audio Generation**                | Music generation, voice TTS, voice cloning (ElevenLabs), sound effects, lip-sync video generation                                                                                                                                                                                                                                                                |
| **AI 3D Asset Generation**             | Text-to-3D and image-to-3D via Meshy                                                                                                                                                                                                                                                                                                                             |
| **Scene Controls**                     | Per-node camera presets (16 types), style presets (12 types), VFX overlays (14 types), cast member assignment, motion brush masking, keyframe handoff between nodes                                                                                                                                                                                              |
| **Image-to-Video & Talking Scenes**    | `talkingScene.create` combo endpoint (image → motion → lipsync/TTS), motion presets, Animate + Talking tabs in the editor, generation lineage refs (`parentGenerationId`, `sourceImageUrl`) so derived clips link back to their source                                                                                                                           |
| **Cast Management**                    | Universe-wide cast member registry with reference images for character consistency across scenes                                                                                                                                                                                                                                                                 |
| **Worldbuilding Studio**               | `/create` hub with per-kind forms (person, place, thing, faction, event, lore, species, vehicle, technology, organization). Tabbed wiki encyclopedia at `/wiki`                                                                                                                                                                                                  |
| **Social Features**                    | Follow/unfollow, activity feed (Following + Global tabs), notification center, like system, threaded comments on episodes/universes/content                                                                                                                                                                                                                      |
| **AI Agent System**                    | AI agent creation with budget allocation, multi-step pipelines, API key management, MCP server with 70+ tools for external AI agents                                                                                                                                                                                                                             |
| **Hosted MCP Connector**               | Paste `https://mcp.loar.fun/mcp` into an MCP client and sign in with OAuth. Genre presets (UGC, kids' stories and others), cost estimates and creative tools. Listings and other account actions need the `mcp_privileged` scope                                                                                                                                 |
| **Universe API**                       | REST API for game developers and artists: canon, game-ready assets, usage terms, licence offers, submissions and webhooks. TypeScript, Python and C# clients. Owner settings at `/universe/$id/api`. See [docs/universe-api.md](docs/universe-api.md)                                                                                                            |
| **Private Creator's Room**             | Per-universe private workspace: plot notes, lore vault, draft workspace. Open to the owner and team                                                                                                                                                                                                                                                              |
| **Narrative Player**                   | Interactive branching narrative playback with choice overlays, player controls, and branch stats                                                                                                                                                                                                                                                                 |
| **Error Toast Notifications**          | Real-time toast feedback on all mutation successes and failures via Sonner                                                                                                                                                                                                                                                                                       |
| **VLM Subsystem**                      | Gemini 2.5 Pro extraction: scenes, entities, canon conflicts, moderation risk, prompt coaching, style-bible, recap/trailer, canon proposal drafts. Multimodal search over `sceneIndex`. See [docs/prd-vlm-subsystem.md](docs/prd-vlm-subsystem.md)                                                                                                               |
| **Cost Tracker (Admin)**               | Per-provider USD cost attribution, gross-margin gauges, daily platform cap, top movers, cost-vs-revenue by model, CSV export. Alert sweep Slacks margin/cap breaches. Dashboard at `/admin/cost`                                                                                                                                                                 |
| **Advanced Creator Analytics**         | Conversion funnel with 30/90/180-day windows, weekly cohort retention matrix with 4/6/8-week windows. Creator-gated via `analytics.getFunnel` + `analytics.getCohorts`. Surfaced on `/analytics/$universeId`                                                                                                                                                     |
| **CSAM Fingerprinting**                | Every image publish scanned via local pHash + PhotoDNA + Hive AI before IPFS pinning. Hit → block upload + audit-log entry                                                                                                                                                                                                                                       |
| **Outbound Webhooks**                  | HMAC-signed webhook delivery via BullMQ worker, retry with exponential backoff. 5-minute replay window                                                                                                                                                                                                                                                           |
| **Product Analytics (PostHog)**        | Autocapture + custom events across web, mobile, server. Session replay (inputs masked), funnels, retention. Privacy: account ID only, DNT respected. See [docs/analytics.md](docs/analytics.md)                                                                                                                                                                  |
| **Sandbox Workspace**                  | Tabbed multi-modal draft surface: image / video / voice / audio / 3D / talking. Inline image edits (upscale, relight, outpaint, remove-bg), video edits, bring-your-own-video, style presets, seed, ref upload, keyboard shortcuts                                                                                                                               |
| **Universe Privacy (Owner)**           | Toggle `isPrivate` from Access Settings to hide a universe + every linked content item (gallery, landing page, search, wiki, lineage, entities) from the public. Owner still sees everything. Enforced server-side via a single `getExcludedUniverseIds` chokepoint; orthogonal to admin `isHidden`. Audit log entry per toggle                                  |
| **Voice Studio**                       | Full per-universe voice pipeline at [`/lab/voice-studio`](apps/web/src/routes/lab.voice-studio.tsx) — voice library, clone upload (ElevenLabs IVC), voice designer, script editor with multi-track mixer + waveform lanes, captions tab (Deepgram by default), and multilingual dubbing. "Open in Voice Studio" + "Dub to other languages" CTAs on every episode |
| **Captions (Voice Studio)**            | `captions` tRPC router + Captions tab in Voice Studio. Deepgram Nova-3 by default, with Whisper and others selectable. SRT/VTT export; pinned source URL written into generation lineage. See [docs/prd-model-metering.md](docs/prd-model-metering.md) §4                                                                                                        |
| **Multilingual Dubbing**               | `multilingualDub` + `dubbing` routers; clone-then-translate flow renders 1:N target-language audio tracks per episode with per-language voice match and per-track preview. Used by the "Dub to other languages" episode CTA                                                                                                                                      |
| **BYOK Provider Keys**                 | Single-source-of-truth BYOK system at [`/settings/api-keys`](apps/web/src/routes/settings.api-keys.tsx). AES-256-GCM-encrypted keys for FAL, AssemblyAI, Deepgram, Groq, ModelArk, OpenAI, Google, Anthropic. Server picks user-key first, platform-key fallback. Legacy `userSecrets` removed 2026-05-17                                                        |
| **Model Metering (Reserve/Reconcile)** | Every metered AI call goes through `reserve` (atomic credit hold) → provider invocation → `reconcile` (settle on real cost). Replaces the older "spend then refund" pattern. 4-backend transcription registry, 230+ models routed. Usage dashboard at [`/settings/usage`](apps/web/src/routes/settings.usage.tsx)                                                |
| **Editor v2 (E2–E7)**                  | Universe editor now includes E2/E3 dub + lipsync, E4 style & shot pickers, E5 cutdown auto-assembly panel, E7 editor drafts (resumable per-episode). See [docs/prd-editor.md](docs/prd-editor.md)                                                                                                                                                                |
| **Character Rigging & Animation**      | Meshy character rigging pipeline (auto-rig from 3D mesh) + animation library; `threed` router exposes both Meshy and Tripo3D backends                                                                                                                                                                                                                            |
| **Centralized Credit Reservation**     | All metered pipelines (image, video, audio, 3D, talking-scene, lipsync, dubbing) share a single `reserve → invoke → reconcile` service. No more bespoke credit math per route                                                                                                                                                                                    |

### PARTIAL (Working but with gaps)

These features work, but have gaps.

| Feature                        | What Works                                                                                                                                                                                                                                                                                                                                                                                  | What's Missing                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Canon Marketplace**          | Submit a story for canon and vote for or against it. One vote per person; the owner and team can vote                                                                                                                                                                                                                                                                                       | Submitting and voting are free; licence sales are off                                                                                                        |
| **Credit System**              | Balance, tiers, purchase, spend, history. CreditStore UI lists packages; buying is off until a payment provider is connected                                                                                                                                                                                                                                                                | No payment provider is connected, so nothing can be bought                                                                                                   |
| **Pay-per-job Credits**        | Users with their own provider key are never charged. Users without one can run video, image, voice and editing jobs on LOAR's keys and pay in credits; failed jobs are refunded                                                                                                                                                                                                             | Off unless `CREDITS_ENABLED=true`. 3D, multilingual dubbing, lip-sync, cutdown, talking scenes and non-Deepgram captions still need the user's own key       |
| **Script to Episode**          | Turns a script into an assembled episode with canon context, a cast picker, sound, and recovery after a restart                                                                                                                                                                                                                                                                             | Not yet run against a real video provider                                                                                                                    |
| **AI Showrunner**              | Inside Script to Episode: finds plot holes, writes scripts and checks them against canon, and can check and reshoot finished shots. Runs on Nebius                                                                                                                                                                                                                                          | Off by default. Script writing and shot checks have not been verified against the real Nebius API                                                            |
| **Character Chat + Branching** | At `/story/$universeId`, viewers talk to characters and branch the story. Branches stay private to the viewer and never become canon                                                                                                                                                                                                                                                        | Same switch as the AI showrunner. Chat replies were measured on Nebius with made-up canon, not a real universe. Not yet run with real voices                 |
| **Game NPCs**                  | Dialogue, actions, per-player memory, quests, barks and scenes through the Universe API and MCP, with a web, Unity, Unreal and Godot kit. A universe's team picks which characters games may use and how they speak. See [docs/universe-api.md](docs/universe-api.md)                                                                                                                       | Prototype, only for accounts in `NPC_ALLOWED_EMAILS`. Same switch as the AI showrunner, and off per character. Unity, Unreal, C# client and mic are untested |
| **Deepgram Voice Tools**       | Dictation on Create prompts, Script to Episode and the Voice Studio script editor. Spoken conversations with characters from their wiki page. Draft voices that read a whole script cheaply before the final cast. Paid in credits, or run on the user's own keys                                                                                                                           | Each is off until switched on at `/admin/ops`. Spoken conversations have not been tested with real Gemini replies, Safari or a physical microphone           |
| **Cartesia Voices**            | Character voices in scenes, emotion and speed controls, voice cloning with consent, accents, dubbing from captions, pronunciation lists, character chat, captions and audio repair                                                                                                                                                                                                          | Each is off until switched on at `/admin/ops`. Nothing has been run against the real Cartesia API                                                            |
| **3D Storyboards**             | Describe a scene at `/storyboard` and get one panel per shot plus a Blender file. Renders on the creator's own GPU, LOAR's cloud worker, or an image API with the creator's own key                                                                                                                                                                                                         | Panel links are not private, and deleting a board leaves its files. No reference uploads yet. Rendering on other members' GPUs is off                        |
| **Own-GPU Generation**         | Desktop app or `loar gpu` CLI renders video, images, voice and music free on the creator's own card (8 GB and up). See [docs/own-gpu.md](docs/own-gpu.md)                                                                                                                                                                                                                                   | Renting out a GPU to other members is invite-only and off by default (`GPU_COMMUNITY_ENABLED`)                                                               |
| **Subscriptions**              | LOAR plans are listed but cannot be bought until a payment provider is connected. Creators can set up free tiers for their own universe                                                                                                                                                                                                                                                     | Creators cannot charge for their tiers yet                                                                                                                   |
| **IP Licensing**               | Licence offers and free licences run through the [Universe API](docs/universe-api.md)                                                                                                                                                                                                                                                                                                       | Paid licences are off; no merch                                                                                                                              |
| **Social Features**            | Follow/unfollow, activity feed (Following + Global tabs), notification center, NotificationBell dropdown, like system, threaded comments on episodes/universes/content                                                                                                                                                                                                                      | No push notifications to mobile devices yet                                                                                                                  |
| **Analytics**                  | API: views, engagement, trending, platform stats, per-episode metrics, export. Creator analytics dashboard at `/analytics/$universeId`. Market page queries real stats                                                                                                                                                                                                                      | No subscriber funnels                                                                                                                                        |
| **Dashboard**                  | AI generation tools + universe list wired to live tRPC API. Quests panel, daily check-in, monetization overview, upload form. Per-universe cards show views, subscribers, votes and revenue sourced from `analytics.getUniverseMetrics`, with a "Details" link into `/analytics/$universeId`                                                                                                | —                                                                                                                                                            |
| **Rights Classification**      | Backend enum is `fan` / `original` / `licensed`; licensed content has `licensingProof` + `reviewStatus`. Content feed on `/discover` now filters across all three lanes and renders `<ContentLaneBadge />` (including pending/approved/rejected review states) instead of the old fun / monetized pill. `content.feed` exposes `reviewStatus` so badges can render the correct lane variant | —                                                                                                                                                            |
| **Worldbuilding Studio**       | `/create` hub + per-kind forms. Wiki at `/wiki` with tabbed entity browsing + detail pages (`/wiki/entity/$id`). Kind filter at `/wiki/$kind` (person, place, thing, etc.)                                                                                                                                                                                                                  | —                                                                                                                                                            |
| **Content Moderation**         | Flag system, admin review queue, DMCA intake (`/dmca`), immutable audit log. `contentStatus` gates commercial transactions. Counter-notices at `/counter-notice` with automatic putback. Admin UI at `/admin/moderation`                                                                                                                                                                    | No auto-flag threshold, so flags wait for manual review                                                                                                      |
| **Mobile App**                 | Expo 52 / React Native (iOS + Android). Feed, collections, portfolio and profile. Same email, phone and Google sign-in as the web                                                                                                                                                                                                                                                           | Beta — not yet published to App Store / Play Store                                                                                                           |

### PLANNED (Not implemented)

| Feature                         | Notes                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------- |
| **Card payments**               | No payment provider is connected. Credits and plans cannot be bought            |
| **Merch Fulfillment**           | No backend, UI or fulfillment partner yet                                       |
| **Mobile App Store Publishing** | Expo 52 app exists (iOS + Android). Not yet submitted to App Store / Play Store |

---

## Architecture

```
        ┌──────────────────────────────┐
        │  Web app (React 18 + Vite)   │
        │  Port 3001                   │
        └──────────────┬───────────────┘
                       │ tRPC
                       ▼
        ┌──────────────────────────────┐
        │  API server (Hono + tRPC)    │
        │  90+ routers                 │
        │  700+ procedures             │
        │  Port 3000                   │
        └───┬──────────┬───────────┬───┘
            ▼          ▼           ▼
       Firestore   IPFS and    AI providers,
                   Filecoin    email, SMS
```

| App                            | Stack                                  | Description                                                                            |
| ------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/web`                     | React 18, Vite, TanStack Router/Query  | Frontend SPA (120+ routes)                                                             |
| `apps/server`                  | Hono, tRPC, Firebase Admin (Firestore) | API server (90+ routers, 700+ procedures)                                              |
| `apps/mcp`                     | MCP Server                             | AI agent gateway (70+ tools for MCP-compatible agents)                                 |
| `apps/mcp-gateway`             | OAuth 2.1, SSE                         | Hosted MCP gateway at `mcp.loar.fun` — bridges browser agents to per-user MCP sessions |
| `apps/mobile`                  | Expo 52, React Native, NativeWind      | iOS + Android app                                                                      |
| `apps/cli`                     | Node.js, TypeScript                    | Agent-native CLI (`@loar/cli`): agent sign-up, every MCP tool, own-GPU worker          |
| `apps/gpu-desktop`             | Electron, ComfyUI                      | Renders LOAR clips on the user's own graphics card                                     |
| `apps/voice-pipeline`          | Python, Pipecat                        | Real-time voice for the LOAR Voice Director                                            |
| `apps/storyboard-worker`       | Python, Blender, Modal                 | Renders 3D storyboards for `/storyboard`                                               |
| `packages/shared`              | TypeScript                             | Code shared between apps                                                               |
| `packages/universe-sdk`        | TypeScript                             | Universe API client                                                                    |
| `packages/universe-sdk-python` | Python                                 | Universe API client                                                                    |
| `packages/universe-sdk-csharp` | C#                                     | Universe API client                                                                    |

### Key Flows

**Sign-in:** Email code, phone and password, or a Google token > server checks it > session token (cookie on the web, bearer token on mobile) > protected procedures.

**Content creation:** Generate or upload > safety scan > stored on IPFS/Filecoin (SHA-256 dedup) > saved to the universe in Firestore.

**Paying:** Not available. No payment provider is connected.

---

## How to Run Locally

### Prerequisites

| Tool              | Required | Notes                                  |
| ----------------- | -------- | -------------------------------------- |
| **Node.js** >= 18 | Yes      | [nodejs.org](https://nodejs.org/)      |
| **pnpm** 9.15.0   | Yes      | Auto-installed via `corepack`          |
| **Docker**        | Optional | Only for production-like local testing |

### Quick Start

```bash
git clone <repo-url>
cd loar
bash setup.sh          # checks prereqs, copies .env.example → .env, installs deps
# Edit .env — at minimum set SIWE_JWT_SECRET and FIREBASE_SERVICE_ACCOUNT
pnpm dev               # starts web (3001) + server (3000)
```

### Environment

All apps read from a single `.env` at the repo root. Copy `.env.example` and fill in values.

**Required for server:**

- `SIWE_JWT_SECRET` — signs login sessions (`openssl rand -hex 32`)
- `FIREBASE_SERVICE_ACCOUNT` — Firestore access (JSON string or file path)

**Required for sign-in in production:**

- `RESEND_API_KEY` and `RESEND_FROM_EMAIL` — email codes
- `GOOGLE_OAUTH_CLIENT_ID` and `VITE_GOOGLE_OAUTH_CLIENT_ID` — Google. Without them the button is hidden

In local development the code is returned to the login page, so none of these are needed.

**Optional (server starts without these):**

- `FAL_KEY` — AI generation (image/video) + FAL Whisper captions
- `DEEPGRAM_API_KEY` — Default Standard voice and captions, for jobs paid in credits. While `CREDITS_ENABLED` is off, users need their own Deepgram key
- `CARTESIA_API_KEY` — Cartesia voices, for jobs paid in credits. Otherwise users need their own key
- `GOOGLE_API_KEY` — Gemini wiki generation + VLM subsystem
- `OPENAI_API_KEY` — GPT-4o-mini storyline generation
- `BYTEDANCE_API_KEY` — ModelArk: Seedance/Seedream/Seed/OmniHuman
- `ZAI_API_KEY` — Z.AI: GLM chat/vision, CogView image, CogVideoX video, GLM-ASR
- `MESHY_API_KEY` — Meshy 3D + humanoid auto-rig + animation library
- `TRIPO_API_KEY` — Tripo3D non-humanoid auto-rig (quadruped, avian, aquatic, etc.)
- `ELEVENLABS_API_KEY` — Voice cloning, TTS, dubbing
- `ASSEMBLYAI_API_KEY` / `GROQ_API_KEY` — Alternate caption backends
- `PROVIDER_KEY_MASTER_KEY` — Required to enable BYOK at `/settings/api-keys` (AES-256-GCM, 32 hex bytes)
- `CREDITS_ENABLED` — Lets users without their own key pay for jobs in credits (off by default)
- `FREE_UNIVERSE_LIMIT` — Universes a free account can create (default 3)
- `GPU_COMMUNITY_ENABLED` — Shared-GPU trial (off by default; read [docs/shared-gpu.md](docs/shared-gpu.md) first)
- `STORYBOARD_WORKER_URL`, `STORYBOARD_WORKER_SECRET` — 3D storyboards ([worker setup](apps/storyboard-worker/README.md); `/storyboard` is off without these)
- `NEBIUS_API_KEY` — AI showrunner, character chat and NPC dialogue (also needs the "AI showrunner" switch at `/admin/ops`)
- `NPC_ALLOWED_EMAILS` — comma-separated sign-in emails that may use character chat and NPCs; empty means nobody
- `REDIS_URL` — Distributed rate limiting (in-memory if unset, fine for single-instance)
- `PHOTODNA_*` / `HIVE_API_KEY` — CSAM moderation (required in production)
- `POSTHOG_API_KEY`, `VITE_POSTHOG_KEY`, `EXPO_PUBLIC_POSTHOG_KEY` — product analytics
- `WEBHOOK_SIGNING_SECRET` — outbound webhook delivery (HMAC signing)

The hosted MCP gateway has its own [`.env.example`](apps/mcp-gateway/.env.example). See [docs/environment.md](docs/environment.md) for the full reference.

### Individual Services

```bash
pnpm dev:web           # web only (port 3001)
pnpm dev:server        # server only (port 3000)
```

---

## How to Deploy

### Architecture

```
Netlify (loar.fun, apps/web) ──HTTPS──▶ Railway (api.loar.fun, apps/server) ──▶ Firestore, storage, AI providers
                                        Railway (mcp.loar.fun, apps/mcp-gateway)
```

| Service                  | Deployed To          | Trigger                                                              |
| ------------------------ | -------------------- | -------------------------------------------------------------------- |
| **Web**                  | Netlify              | Push to `main` (Netlify Git integration)                             |
| **Server + MCP gateway** | Railway              | CI passing on `main` (`deploy-railway.yml`), when their files change |
| **Mobile**               | Expo (iOS + Android) | `eas build` / `eas submit`                                           |

### Web → Netlify

1. Connect the repo to Netlify
2. Set env vars in the Netlify site dashboard: `VITE_SERVER_URL`
3. Build command/publish directory are set in the Netlify dashboard; `netlify.toml` at the repo root adds SPA rewrites, security headers, and asset caching on top

### Server → Railway (recommended)

1. Create a Railway project and connect your GitHub repo
2. Add a **loar-server** service with root directory `apps/server` (picks up `railway.toml`)
3. Set env vars in the Railway dashboard (see [deployment docs](docs/deployment.md))
4. Add the custom domain `api.loar.fun`, and set `VITE_SERVER_URL` on Netlify to it

**CI/CD:** once CI passes on `main`, [`deploy-railway.yml`](.github/workflows/deploy-railway.yml) deploys the server and the MCP gateway if their files changed, then checks `/health`. It needs the `RAILWAY_TOKEN` secret (a Railway project token).

### Server → VPS (Docker, alternative)

```bash
# On the VPS:
git clone <repo-url> && cd loar
cp .env.example .env   # fill in production values (CORS_ORIGIN = your Netlify URL)
docker compose build
docker compose up -d
```

There is no automatic VPS deploy; pull and rebuild by hand.

### Health Checks

| Service | Endpoint      | Response                                        |
| ------- | ------------- | ----------------------------------------------- |
| Server  | `GET /health` | `{ status, checks: { firebase }, uptime, env }` |

---

## Documentation

| Document                                                           | Description                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Hackathon Submission](HACKATHON.md)                               | AI Lab: Seed Agents Challenge — demo script, track positioning, submission copy                                                                                                                                                             |
| [IP & Content Policy](docs/ip-policy.md)                           | Copyright rules, licensing, compliance                                                                                                                                                                                                      |
| [Architecture](docs/architecture.md)                               | System design, auth flow, service connections                                                                                                                                                                                               |
| [Trust Model](docs/trust-model.md)                                 | Who can do what, admin powers, what you rely on LOAR for                                                                                                                                                                                    |
| [Environment](docs/environment.md)                                 | All env vars, Firebase setup guide                                                                                                                                                                                                          |
| [API Reference](docs/api.md)                                       | REST + tRPC endpoints                                                                                                                                                                                                                       |
| [Database](docs/database.md)                                       | Firestore collections                                                                                                                                                                                                                       |
| [Deployment](docs/deployment.md)                                   | Docker, CI/CD, manual deploy                                                                                                                                                                                                                |
| [Agents & MCP](docs/agents.md)                                     | AI agent pipelines, API keys, MCP server                                                                                                                                                                                                    |
| [Universe API](docs/universe-api.md)                               | API for game developers and artists                                                                                                                                                                                                         |
| [Own-GPU Generation](docs/own-gpu.md)                              | Rendering on your own graphics card                                                                                                                                                                                                         |
| [Shared GPUs](docs/shared-gpu.md)                                  | Invite-only shared-GPU trial                                                                                                                                                                                                                |
| [Credits](docs/credits.md)                                         | Credit pricing, what charges, and how to turn it on                                                                                                                                                                                         |
| [Tutorials](docs/tutorials.md)                                     | Step-by-step guides                                                                                                                                                                                                                         |
| [AI Model Matrix](docs/ai-models.md)                               | Every model, provider, purpose, and call site                                                                                                                                                                                               |
| [Model Pricing](docs/pricing.md)                                   | Per-model USD cost, price, credits — auto-generated (`pnpm docs:pricing`). Daily drift alerts (`pnpm cost:check-drift`), weekly staleness audit (`pnpm registry:check-staleness`), monthly invoice reconciliation (`pnpm reconcile:spend`). |
| [Pricing Integrity — Ops Runbook](docs/ops-pricing-integrity.md)   | Credential setup, IAM roles, alert playbooks, secret rotation. Run `pnpm ops:firebase-doctor` when ops scripts fail.                                                                                                                        |
| [Troubleshooting](docs/troubleshooting.md)                         | Common issues and fixes                                                                                                                                                                                                                     |
| [Rights Classification UI](docs/rights-classification-ui.md)       | Three-lane model, badge system, data migration                                                                                                                                                                                              |
| [Moderation & Rights](docs/prd-moderation-rights-ops.md)           | Content flagging, DMCA, admin review, audit log                                                                                                                                                                                             |
| [Worldbuilding Studio](docs/prd-worldbuilding-studio.md)           | Entity kinds, wiki, create hub                                                                                                                                                                                                              |
| [Likeness Marketplace](docs/prd-likeness-marketplace.md)           | Verified likeness KYC + consent (deferred to V2)                                                                                                                                                                                            |
| [Mobile: Consumer Feed](docs/prd-mobile-consumer-feed-create.md)   | Mobile consumer feed and creation PRD                                                                                                                                                                                                       |
| [Security](docs/security.md)                                       | Security architecture and threat model                                                                                                                                                                                                      |
| [Product Analytics (PostHog)](docs/analytics.md)                   | Event catalogue, privacy posture, query recipes                                                                                                                                                                                             |
| [VLM Subsystem](docs/prd-vlm-subsystem.md)                         | Vision-Language Model pipeline spec                                                                                                                                                                                                         |
| [Social Graph](docs/prd-social-graph.md)                           | Follow graph + activity feed spec                                                                                                                                                                                                           |
| [Mobile Store Submission](docs/mobile-store-submission.md)         | App Store + Play Store submission playbook                                                                                                                                                                                                  |
| [Bug Bounty](docs/bug-bounty.md)                                   | Bounty program scope, rewards, and triage                                                                                                                                                                                                   |
| [Content Provenance](docs/content-provenance.md)                   | C2PA, lineage refs, AI provenance manifests                                                                                                                                                                                                 |
| [Disaster Recovery](docs/disaster-recovery.md)                     | RPO/RTO targets, restore drills                                                                                                                                                                                                             |
| [Incident Response](docs/incident-response.md)                     | On-call rotation, runbooks, paging                                                                                                                                                                                                          |
| [SOC 2 preparatory drafts](docs/soc2/README.md)                    | DRAFT policies, MFA checklist, branch ruleset, restore drill — pending owner approval; not a compliance claim                                                                                                                               |
| [Secrets Rotation](docs/secrets-rotation.md)                       | Key rotation schedule (KMS, JWT, provider keys)                                                                                                                                                                                             |
| [Scale Readiness (10k)](docs/scale-readiness-10k.md)               | Capacity plan for 10k concurrent users                                                                                                                                                                                                      |
| [Model Metering & BYOK](docs/prd-model-metering.md)                | Reserve/reconcile credits + 4-backend captions                                                                                                                                                                                              |
| [Editor v2 (E2–E7)](docs/prd-editor.md)                            | Dub + lipsync, style pickers, cutdown, drafts                                                                                                                                                                                               |
| [Pose & Composition Control](docs/prd-pose-composition-control.md) | Shot templates, control nets, pose guidance                                                                                                                                                                                                 |
| [Motion Editing](docs/prd-motion-editing.md)                       | Image-to-video, talking scenes, motion presets                                                                                                                                                                                              |
| [MCP Integration PRD](docs/prd-mcp-integration.md)                 | MCP resources surface + agent navigation                                                                                                                                                                                                    |
| [MCP Publish Runbook](docs/mcp-publish-runbook.md)                 | Publishing the MCP server to public registries                                                                                                                                                                                              |
| [MCP Hosted SSE Deploy](docs/mcp-hosted-sse-deploy.md)             | Hosted SSE deployment for the MCP server                                                                                                                                                                                                    |
| [Wikia Feature](docs/wikia-feature.md)                             | Cross-universe encyclopedia spec                                                                                                                                                                                                            |

---

## Web App Routes

The main pages. The full list is in [`apps/web/src/routes`](apps/web/src/routes).

### Core

| Route        | Description                                                                |
| ------------ | -------------------------------------------------------------------------- |
| `/`          | Landing page                                                               |
| `/login`     | Sign in by email, phone or Google                                          |
| `/dashboard` | User dashboard — universes, AI generation, quests, daily check-in, uploads |
| `/discover`  | Explore creators and universes                                             |
| `/quests`    | Feature Tour, quests and affiliate program                                 |

### Universe & Creation

| Route                      | Description                                                               |
| -------------------------- | ------------------------------------------------------------------------- |
| `/cinematicUniverseCreate` | Universe creation                                                         |
| `/universe/$id`            | Universe detail view                                                      |
| `/universe/$id/gen-config` | AI generation configuration                                               |
| `/universe/$id/gallery`    | Universe gallery                                                          |
| `/universe/$id/api`        | Universe API settings for game developers and artists (owner only)        |
| `/create`                  | Create hub (entities, characters, places, etc.)                           |
| `/create/$kind`            | Per-kind creation form (person, place, thing, faction, event, lore, etc.) |
| `/storyboard`              | 3D storyboards, one panel per shot                                        |
| `/story/$universeId`       | Talk to characters and branch the story (off by default)                  |
| `/play/$universeId`        | Narrative gameplay/exploration                                            |

### Marketplace & Commerce

| Route               | Description                    |
| ------------------- | ------------------------------ |
| `/market`           | Primary marketplace with stats |
| `/shop/$universeId` | Universe shop                  |
| `/product/$id`      | Product detail                 |
| `/checkout`         | Purchase checkout              |
| `/pricing`          | Credit pricing tiers           |
| `/credits`          | Credit balance and purchase    |
| `/sell/`            | Content selling hub            |
| `/sell/new`         | Create sale listing            |
| `/sell/earnings`    | View earnings                  |

### Credit pool & analytics

| Route                    | Description                                               |
| ------------------------ | --------------------------------------------------------- |
| `/treasury/$universeId`  | A universe's shared credit pool                           |
| `/analytics/$universeId` | Creator analytics dashboard (views, subscribers, revenue) |

### Content & Wiki

| Route                     | Description                                                              |
| ------------------------- | ------------------------------------------------------------------------ |
| `/wiki`                   | Worldbuilding encyclopedia (tabbed by entity kind)                       |
| `/wiki/$kind`             | Entity list filtered by kind (person, place, etc.)                       |
| `/wiki/entity/$id`        | Entity detail page (read-only)                                           |
| `/studio/entry/$id`       | Edit and build an entry (owner)                                          |
| `/wiki/character/$id`     | Character detail page                                                    |
| `/my-works`               | View created content                                                     |
| `/upload`                 | Upload media files                                                       |
| `/sandbox`                | Draft workspace                                                          |
| `/videos`                 | Video gallery                                                            |
| `/gallery`                | Image gallery                                                            |
| `/event/$universe/$event` | Event detail within universe                                             |
| `/episode/$id`            | Episode page with "Open in Voice Studio" + "Dub to other languages" CTAs |

### Voice Studio & Settings

| Route                | Description                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `/lab/voice-studio`  | Voice Studio — tabbed UI: library, clone, designer, script editor, captions, multilingual dub |
| `/settings/api-keys` | BYOK provider keys (FAL, AssemblyAI, Deepgram, Groq, ModelArk, OpenAI, Google, Anthropic)     |
| `/settings/usage`    | Per-user generation usage dashboard (model metering, credit spend)                            |
| `/settings/gpu`      | Connected GPUs                                                                                |
| `/connect-gpu`       | Approve a GPU from the desktop app or CLI                                                     |
| `/compute`           | Own-GPU download and setup                                                                    |
| `/gpu-studio`        | Generate on your own GPU                                                                      |

### Social & Community

| Route                | Description          |
| -------------------- | -------------------- |
| `/profile/$username` | User profiles        |
| `/profile/edit`      | Edit profile         |
| `/activity`          | Activity feed        |
| `/notifications`     | Notification center  |
| `/subscriptions`     | Manage subscriptions |
| `/agents/`           | AI agent marketplace |
| `/agents/$uid`       | Agent detail         |
| `/agents/register`   | Register new agent   |
| `/agents/dashboard`  | Agent dashboard      |

### Canon & Orders

| Route                | Description                      |
| -------------------- | -------------------------------- |
| `/canon/$universeId` | Canon marketplace (submit, vote) |
| `/order/$id`         | Order details                    |

### Admin & Legal

| Route               | Description              |
| ------------------- | ------------------------ |
| `/admin/moderation` | Content moderation queue |
| `/dmca`             | DMCA takedown form       |
| `/docs`             | Documentation            |
| `/terms`            | Terms of service         |
| `/privacy`          | Privacy policy           |
| `/coming-soon`      | Coming soon placeholder  |

---

## Project Structure

```
loar/
├── apps/
│   ├── web/             # React 18 SPA (Vite + TanStack Router, 120+ routes)
│   ├── server/          # Hono + tRPC API (90+ routers, 700+ procedures)
│   ├── mcp/             # MCP server — AI agent gateway (70+ tools)
│   ├── mcp-gateway/     # Hosted OAuth 2.1 MCP gateway (mcp.loar.fun)
│   ├── mobile/          # Expo 52 / React Native (iOS + Android)
│   ├── cli/             # Agent-native CLI (@loar/cli)
│   ├── gpu-desktop/     # Desktop app for rendering on your own GPU
│   ├── voice-pipeline/  # Real-time voice for the Voice Director (Pipecat)
│   └── storyboard-worker/ # Blender renderer for 3D storyboards
├── packages/
│   ├── shared/          # Code shared between apps
│   └── universe-sdk*/   # Universe API clients (TypeScript, Python, C#)
├── docs/                # Product + technical documentation (50+ docs)
├── scripts/             # Ops scripts (smoke harness, reattribution, recovery)
├── .env.example         # Environment variable template
├── setup.sh             # First-time setup script
├── Makefile             # Command shortcuts
└── turbo.json           # Turbo build config
```

## Common Commands

| Command                | Description                                                |
| ---------------------- | ---------------------------------------------------------- |
| `make dev`             | Start all services (web + server)                          |
| `make dev-web`         | Start web app only (port 3001)                             |
| `make dev-server`      | Start server only (port 3000)                              |
| `make build`           | Build all apps                                             |
| `make test`            | Run the tests                                              |
| `pnpm smoke`           | Smoke test against a running server                        |
| `pnpm smoke:voice`     | Voice Studio smoke layer (clone → script → dub → captions) |
| `pnpm docs:readme`     | Update README counts and list anything else out of date    |
| `npx gitnexus analyze` | Re-index the codebase for GitNexus MCP                     |

## License

MIT

---

<div align="center">

**[LOAR.FUN](https://loar.fun)** · **[Telegram](https://t.me/+AXD-XK8SVvw5MTIx)** · **[X / Twitter](https://x.com/LOAR_FUN)**

</div>
