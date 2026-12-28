# Changelog

All notable changes to `@loar/mcp-server`.

## Unreleased

### Added

- The user's own GPU: `loar_gpu_status` and `loar_gpu_voice`. The image, video and music tools say how to run on it.
- Characters as NPCs in games: `loar_npc_setup`, `loar_npc_talk`, `loar_npc_quests`, `loar_npc_voices`, `loar_npc_set_voice`.

### Removed

- Every blockchain tool: Uniswap swaps, Arc payments, ENS names, ERC-8004 reputation, NFT minting, the governance agent and on-chain royalty reports. `loar_submit_to_canon` no longer takes `universeToken`, `loar_universe_buy_license` no longer takes `txHash`, and listings are priced in credits.

## 0.3.0 — 2026-12-12

### Fixed

- `loar_generate_3d` called `threed.textToPreview` / `threed.imageToModel`, which do not exist, so every call failed. It now calls `threed.textTo3DPreview` / `threed.imageTo3D` and takes `imageUrls` (1–4) and `quality`; a single `imageUrl` is still accepted.
- `loar_generate_image` sent `count` / `aspectRatio`, which the server ignored. It now sends `numImages` / `imageSize`, and offers the sizes the server accepts (`portrait_9_16` did not exist). The old names are still mapped.
- `loar_universe_manifest.kinds` was an array schema without `items`, which strict clients reject.
- `loar_generate_sound_effect` sent `prompt`; the server reads `text`, so every call failed validation. It now takes `text` (`prompt` still mapped).
- `loar_create_asset_pack` could never succeed: the server requires `entityKind`, `entityName` and `entityDescription`. The tool now looks them up with `entities.get`.
- `loar_create_content` could never succeed: the server requires `classification` and an `ipDeclaration`. `classification` is now required and the declaration is built from it (plus optional `license` and `usesCopyrightedMaterial`). `mediaType` offers the server's values (`model` → `3d`).
- Enums advertised from the server's schemas: entity kinds (list + manifest), pack capabilities, agent permissions, TTS models.
- Error text is the server's message (zod issues flattened to `path: message`), not the raw tRPC JSON envelope. HTTP 409 now reports `CONFLICT` instead of `INTERNAL_ERROR`.

### Added

- Streamable HTTP at `/mcp`, alongside stdio and legacy SSE.
- Creation tools: model list, cost estimate, genre presets, editing, captions, lip-sync, dubbing, episodes, music, and a constrained upload URL.
- Hosted gateway OAuth: refresh tokens, dynamic client registration, client-id metadata documents, and a narrower default key.
- Tool annotations on every tool (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so clients can auto-approve reads and confirm payments, swaps, mints, licence purchases and key creation.
- Server `instructions` sent at initialize: credits, jobs, resources, the 3D character flow, and which tools need explicit user intent.
- Tripo character tools: `loar_entity_to_3d`, `loar_make_character_puppet`, `loar_rig_character`, `loar_animate_character`, `loar_animation_catalog`. They return a `jobId` that `loar_get_job_status` and progress streaming already understand.
- Address format checks also cover `to`, `tokenIn` and `tokenOut`.
- Universe API tools for game devs and artists: `loar_universe_access`, `loar_universe_manifest`, `loar_universe_request_access`, `loar_universe_accept_terms`, `loar_universe_submit`, `loar_universe_list_submissions`, `loar_universe_list_offers`, `loar_universe_buy_license`, `loar_universe_report_royalty`, and webhooks: `loar_universe_create_webhook`, `loar_universe_list_webhooks`, `loar_universe_delete_webhook`.

### Changed

- List and flag inputs are real arrays and booleans in the schemas (`capabilities`, `permissions`, `specialties`, `imageUrls`, `persist`, `withAudio`). Comma-separated strings and `"true"`/`"false"` still work.
- `loar_zai_generate_video` description now names Veo 3.1, which is what the server runs.
- `@modelcontextprotocol/sdk` range corrected to `^1.29.0` (the version actually installed) in this package and the gateway.

### Removed

- `loar_propose_collab` and `loar_record_collab_episode`: there is no `collabs` router on the server, so they always returned 404.

## 0.2.0 — 2026-04-19

First public release. Production-hardened from the hackathon stdio prototype.

### Added

- **SSE transport** — `LOAR_MCP_TRANSPORT=sse` runs an HTTP server with `GET /sse`, `POST /messages?sessionId=<id>`, and `GET /health`. One MCP session per connection, session-scoped Server instances.
- **MCP resources** — `resources/list` and `resources/read` proxy to `mcp.resources.*` on the LOAR server. URI scheme: `loar://universe/{address}`, `loar://entity/{id}`, `loar://creation/{genId}`, `loar://profile/{address}`, `loar://credits`.
- **Progress streaming** — tool calls that include `_meta.progressToken` poll `jobs.status` every 2s and emit `notifications/progress` until the job reaches a terminal state. Max 10-minute budget.
- **Unified status + cancel tools** — `loar_get_job_status` and `loar_cancel_generation` work across all 5 async generation backends (video, image, voice, 3D, studio packs).
- **Structured error codes** — `_meta.errorCode` on every failed tool response: `INSUFFICIENT_CREDITS`, `RATE_LIMITED`, `MODERATION_BLOCKED`, `INVALID_INPUT`, `UPSTREAM_TIMEOUT`, `NOT_FOUND`, `FORBIDDEN`, `UNKNOWN_TOOL`, `INTERNAL_ERROR`. SKILL.md uses these for branching without string-matching.

### Changed

- **Bearer auth** — client now sends `Authorization: Bearer loar_<...>`. The LOAR server accepts both `Authorization: Bearer` and legacy `X-API-Key` for the same key, so existing integrations keep working.
- **Permission enforcement moved server-side** — removed `LOAR_MCP_PERMISSION_LEVEL` and `TOOL_PERMISSIONS`. The API key's scopes are the single source of truth; `FORBIDDEN` relays as a structured error code.
- **Local rate limit removed** — LOAR server enforces per-key rate limits (300/min for `mcp_server`-scoped keys, 60/min for others). 429 from upstream surfaces as `RATE_LIMITED`.

### Published surface

`bin: loar-mcp-server` — installable via `npx @loar/mcp-server`.

### Requires

- Node ≥ 18
- A LOAR API key with the `mcp_server` scope (generate at https://loar.fun Settings → API Keys)
- `@modelcontextprotocol/sdk@^0.5.0` (bundled as dependency)

### Server-side companion changes

This release pairs with server-side additions documented in [`docs/prd-mcp-integration.md`](../../docs/prd-mcp-integration.md):

- `mcp_server` meta-scope with scope inheritance
- `clientToken` idempotency across `generation.generate`, `image.generate`, `voice.synthesize`, `voice.soundEffect`, `threed.textTo3DPreview`, `threed.imageTo3D`, `studio.createEntityPack`
- `webhookUrl` signed-POST delivery (HMAC-SHA256) on job terminal state
- Unified `jobs.status` + `jobs.cancel` tRPC procedures
- `mcp.resources.list` + `mcp.resources.read` navigation surface
- `X-Loar-End-User-Address` passthrough for MCP relays

## 0.1.0 — 2026-03-xx (internal)

Hackathon prototype. Stdio transport only, X-API-Key auth, no resources, no
progress, no cancellation, no idempotency, no webhooks. Not published to npm.
