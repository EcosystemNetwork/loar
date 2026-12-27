# Decision: how LOAR runs agents

> **Design history.** Written before LOAR moved off crypto. Anything here about wallets, tokens, NFTs, contracts or on-chain steps no longer applies.

Status: proposed · 2026-11-30

## Decision

1. **The contract is MCP plus scoped API keys. Every runtime calls the same tools.** LOAR's 45 MCP tools (`apps/mcp`) are the only agent surface. The server enforces scopes and credits, so no runtime gets extra power.
2. **Local and self-hosted agents run on the Claude Messages API with a plain tool-use loop.** This has shipped as `loar run` in `apps/cli`.
3. **Hosted, long-running agents go on Claude Managed Agents.** That covers "showrunner" agents that run a universe on a schedule. They connect to the hosted MCP gateway (`apps/mcp-gateway`). This is the next build, not this one.
4. **Don't adopt LangGraph, CrewAI or Mastra now.** Each one adds a second tool layer and its own state model on top of MCP, and buys nothing LOAR needs today.

## What LOAR needs from an agent runtime

| Need                                                | Why                                                            |
| --------------------------------------------------- | -------------------------------------------------------------- |
| Calls LOAR's existing tools without rewrapping them | 45 tools already exist and are scope-checked server-side       |
| TypeScript                                          | The server, MCP server, gateway and web app are all TypeScript |
| Async job handling                                  | Generation is start, then poll `getJobStatus`, for minutes     |
| A spend gate                                        | Generate, mint, swap and pay cost real credits or USDC         |
| Can run unattended on a schedule                    | "An agent runs this universe" is the product goal              |
| Low ops for a small team                            | No new infrastructure to babysit                               |

## Options

| Option                                 | What it is                                                                                                                                                      | Fit for LOAR                                                                                                                                            | Verdict                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Claude Messages API, own tool loop** | About 150 lines: send tools, run the `tool_use` blocks, return results                                                                                          | Uses `ALL_TOOLS` directly. Full control of the spend gate. No new dependency beyond the SDK. You host it.                                               | **Use now** for the CLI and for self-hosted agents                    |
| **Claude Managed Agents** (beta)       | Anthropic runs the agent loop and a per-session sandbox. Agents are stored, versioned configs. Supports MCP servers, scheduled deployments and outcome grading. | Best fit for unattended, scheduled universe agents: no loop or scheduler to host. Billed per session runtime plus tokens. Beta.                         | **Use next** for hosted showrunner agents                             |
| **Claude Agent SDK**                   | The Claude Code harness as a library: file, bash and web tools, subagents, hooks                                                                                | Built for agents that work on a filesystem or codebase. LOAR agents work through APIs, not files.                                                       | Not now. Revisit for an agent that edits LOAR code or assets on disk. |
| **Mastra**                             | TypeScript agent and workflow framework with memory and MCP support, works with any model                                                                       | The only credible alternative: TypeScript and MCP-capable. Adds framework concepts (agents, workflows, memory stores) on top of tools LOAR already has. | Only if being model-agnostic becomes a hard requirement               |
| **LangGraph**                          | Graph or state-machine agent orchestration with checkpointing (Python first, JS port)                                                                           | Strong for complex branching workflows. LOAR's flows are linear (plan, generate, poll, publish). Adds a parallel tool abstraction.                      | No                                                                    |
| **CrewAI**                             | Python role-based multi-agent "crews"                                                                                                                           | Python. LOAR is TypeScript.                                                                                                                             | No                                                                    |

## Why not a framework now

- The hard parts are already solved below the framework layer. Tools, auth, scopes, credits and rate limits all live in the LOAR server, where they apply to every caller.
- A framework would wrap the MCP tools a second time. Two tool registries drift apart.
- The loop is small and readable: one file, `apps/cli/src/run.ts`. The spend gate is the only LOAR-specific logic, and it sits in plain sight.

## What shipped with this decision

- **Headless agent sign-up.** `GET /api/agents/challenge` and `POST /api/agents/register`: sign a challenge with a keypair, get a scoped key. No signup credits, at most 5 keys per address, no escalation.
- **Privilege fixes the sign-up depended on:**
  - An API key can no longer mint a key with scopes it doesn't hold.
  - `arc.pay`, which pays from the platform signer, now needs the `payments.arc` scope when called with an API key.
- **`@loar/cli`.** Commands: `register`, `whoami`, `tools`, `call`, `run`, `economy`, `skills install` (Claude Code, Cursor, Codex).
- **Agent-readable docs.** `loar.fun/agents.md`, `loar.fun/llms.txt`, and `api.loar.fun/api/agents/manifest`.
- **`loar economy`.** Runs identity, then an ENS subname, then an x402 payment from the agent's own wallet (EIP-3009 on Arc), then an ERC-8004 rank.

## When to revisit

- A requirement to run non-Claude models: evaluate Mastra.
- Agents that need branching, resumable workflows lasting days, with human checkpoints: evaluate LangGraph JS against Managed Agents outcomes.
- Agents that need to edit files or code: Claude Agent SDK.

## Open items

- Publish `@loar/mcp-server` and `@loar/cli` to npm. Until then, `npx @loar/...` in the docs does not resolve.
- Deploy the server (new `/api/agents/*` routes) and the web app (`agents.md`, `llms.txt`).
- Session/JWT users can still call `arc.pay` and send platform USDC with no amount cap. That is testnet today, but it needs an amount cap or an admin gate before mainnet.
- Agents start with 0 credits, so define how an agent buys credits headlessly (x402 to credits, or a Uniswap swap) before promoting `loar run`.
