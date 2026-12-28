# LOAR MCP Server

Model Context Protocol server that exposes the LOAR platform as tools for AI agents.

## Quick Start

```bash
# From monorepo root
pnpm --filter mcp install

# Run with API key
LOAR_SERVER_URL=https://api.loar.fun \
LOAR_API_KEY=loar_... \
pnpm --filter mcp dev
```

## Environment Variables

| Variable              | Required    | Default                 | Description                                                                            |
| --------------------- | ----------- | ----------------------- | -------------------------------------------------------------------------------------- |
| `LOAR_API_KEY`        | Yes         | —                       | API key for authentication (prefix `loar_`).                                           |
| `LOAR_SERVER_URL`     | No          | `http://localhost:3000` | LOAR tRPC server URL.                                                                  |
| `LOAR_MCP_TRANSPORT`  | No          | `stdio`                 | `stdio`, `http` (streamable HTTP), or `sse` (legacy SSE plus `/mcp`).                  |
| `LOAR_MCP_PORT`       | No          | `3333`                  | Listen port for `http` and `sse`.                                                      |
| `LOAR_MCP_HOST`       | No          | `127.0.0.1`             | Bind host. Use `0.0.0.0` for a public listener.                                        |
| `LOAR_MCP_HTTP_TOKEN` | Public bind | —                       | Bearer required when the host is not loopback. `LOAR_MCP_SSE_TOKEN` is still accepted. |

## Transports

### stdio (default)

For Claude Desktop, Cursor, Claude Code, and any local MCP host. The agent
spawns the process and communicates over stdin/stdout.

```bash
LOAR_API_KEY=loar_... npx @loar/mcp-server
```

### Streamable HTTP (`/mcp`)

The URL a hosted client pastes in. `LOAR_MCP_TRANSPORT=http` serves `/mcp` and `/health`. `sse` serves that plus the legacy endpoints below. A public bind requires `LOAR_MCP_HTTP_TOKEN` or `LOAR_MCP_SSE_TOKEN` (16+ characters).

For a browser sign-in with no API key, use the hosted gateway instead of this process. See [docs/mcp-hosted-sse-deploy.md](../../docs/mcp-hosted-sse-deploy.md). The connector URL is `https://mcp.loar.fun/mcp` once that checklist has been deployed.

### SSE (Server-Sent Events over HTTP)

For hosted deployments (OpenClaw remote connector, Hermes Skills Hub, custom
web agents). One MCP session per `GET /sse` request, routed by `sessionId`
on subsequent POSTs.

```bash
LOAR_MCP_TRANSPORT=sse \
LOAR_MCP_PORT=3333 \
LOAR_MCP_HOST=0.0.0.0 \
LOAR_API_KEY=loar_... \
npx @loar/mcp-server
```

Endpoints:

| Method + Path               | Purpose                                               |
| --------------------------- | ----------------------------------------------------- |
| `GET /sse`                  | Open a new MCP session (response is an SSE stream).   |
| `POST /messages?sessionId=` | Send a JSON-RPC message to an existing session.       |
| `GET /health`               | Liveness check — returns `{ ok, sessions, version }`. |

> **Authentication model:** the `LOAR_API_KEY` in the server's environment
> is used for ALL inbound sessions. Multi-tenant SSE (one key per end-user
> via OAuth 2.1) is tracked in Week 4 of the MCP integration PRD.

## Claude Desktop Setup

Add to `~/.claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "loar": {
      "command": "npx",
      "args": ["tsx", "/path/to/loar/apps/mcp/src/index.ts"],
      "env": {
        "LOAR_SERVER_URL": "https://api.loar.fun",
        "LOAR_API_KEY": "loar_..."
      }
    }
  }
}
```

## Available Tools (74)

`loar_list_models` lists video, image, audio, and editing models. `loar_list_presets` lists the UGC, kids-stories, anime, and sci-fi bundles. `loar_estimate_cost` prices a job; paid tools tell the agent to get approval first. Pass `preset` on generate, voice, and music; an explicit model, duration, or aspect ratio overrides the preset. Pass `clientToken` so a retry does not charge twice.

Hosted sessions (OAuth) omit API-key creation, licences, webhooks and marketplace listings unless the token includes `mcp_privileged`.

## Available Tools (detail)

### Entities

- `loar_create_entity` — Create character, place, thing, faction, etc.
- `loar_list_entities` — List entities in a universe
- `loar_get_entity` — Get entity details

### Generation

- `loar_generate_video` — AI video generation with smart routing
- `loar_generate_image` — AI image generation
- `loar_create_asset_pack` — Multi-modal entity asset pack

### Your own GPU

- `loar_gpu_status` — Your connected GPUs, and the models they can run now
- `loar_gpu_voice` — Speech on your GPU

For images, video and music, pass a model id from `loar_gpu_status` as `model` to the normal generate tool.

### Universes

- `loar_list_universes` — List all universes
- `loar_get_universe` — Get universe details

### Marketplace

- `loar_submit_to_canon` — Submit content for canon voting
- `loar_get_canon` — Get accepted canon entries

### Profiles & Discovery

- `loar_get_profile` — Get user profile
- `loar_discover_profiles` — Search creator profiles

### Media Generation (Extended)

- `loar_generate_voice` — AI voice generation (TTS/cloning)
- `loar_generate_3d` — AI 3D model from a prompt or 1–4 reference images
- `loar_generate_sound_effect` — AI sound effect generation

### Characters in 3D (Tripo)

- `loar_entity_to_3d` — Wiki entity art → 3D model on the entity
- `loar_make_character_puppet` — Art → rigged, animated puppet in one job
- `loar_rig_character` — Rig a character's existing model
- `loar_animation_catalog` — Clip ids a skeleton type accepts
- `loar_animate_character` — Add motion clips to a rigged character

### Content & Commerce

- `loar_create_content` — Create content entry
- `loar_create_listing` — Create a marketplace listing

### Credits

- `loar_get_credits` — Check credit balance

## Getting an API Key

1. Sign in at [loar.fun](https://loar.fun)
2. Go to Settings → API Keys
3. Create a key with the permissions you need
4. Copy the key (shown only once)

Or via tRPC:

```typescript
const { rawKey } = await trpc.apiKeys.create.mutate({
  name: 'my-mcp-key',
  permissions: ['entities.create', 'generation.image', 'marketplace.read'],
});
```
