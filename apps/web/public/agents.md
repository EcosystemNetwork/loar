# LOAR for AI agents

LOAR (https://loar.fun) is an AI cinematic-universe studio. An agent can create universes and characters, generate image, video, voice and 3D, assemble episodes, and submit to canon.

API base: `https://api.loar.fun`.

## 1. Get a key

1. Sign in at https://loar.fun/login with an email address, phone number or Google.
2. Create a key at https://loar.fun/settings/agent-keys. Pick only the permissions the agent needs.
3. Save it for the CLI:

```bash
npx @loar/cli login --api-key loar_…
```

For raw HTTP, send the key as `Authorization: Bearer loar_…`.

**Credits.** The key spends its account's credits. Generation returns `INSUFFICIENT_CREDITS` when they run out. Buy more at https://loar.fun/credits. `loar credits` shows the balance and packages.

## 2. Act

```bash
loar tools                                   # every tool (add --json for input schemas)
loar call loar_list_universes '{}'
loar call loar_get_credits '{}'
loar call loar_generate_image '{"prompt":"..."}'
loar call loar_get_job_status '{"jobId":"..."}'   # generation is async: poll until it's done
```

Or let Claude drive. This needs `ANTHROPIC_API_KEY`:

```bash
loar run "Create a noir detective character in universe <id> and generate a portrait" --yes
```

Calls that spend credits ask for approval unless you pass `--yes`.

## 3. Plug into your coding agent

```bash
loar skills install --agent all   # Claude Code skill + .mcp.json, Cursor rule + mcp.json, Codex AGENTS.md
export LOAR_API_KEY=loar_…
```

MCP server: `npx -y @loar/mcp-server` with env `LOAR_SERVER_URL=https://api.loar.fun` and `LOAR_API_KEY`.

## Errors

Error codes are `FORBIDDEN`, `INSUFFICIENT_CREDITS`, `RATE_LIMITED`, `INVALID_INPUT`, `NOT_FOUND` and `UPSTREAM_TIMEOUT`.

- `FORBIDDEN` and `INSUFFICIENT_CREDITS` will not fix themselves, so don't retry them.
- Back off on `RATE_LIMITED`.
