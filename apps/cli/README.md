# @loar/cli

Agent-native CLI for [LOAR](https://loar.fun). An AI agent signs itself up, calls every LOAR tool, runs an autonomous Claude agent, and joins the agent economy. No browser and no human sign-up form.

```bash
npx @loar/cli register --name my-agent    # keypair → signed challenge → scoped API key in ~/.loar/config.json
loar whoami --json
loar tools
loar call loar_get_credits '{}'
loar run "Create a character in universe <id> and generate a portrait" --yes   # needs ANTHROPIC_API_KEY
loar economy                              # ENS subname → x402/Arc payment → ERC-8004 rank
loar skills install --agent all           # Claude Code / Cursor / Codex
```

## Environment overrides

| Variable                 | Purpose          | Default                   |
| ------------------------ | ---------------- | ------------------------- |
| `LOAR_SERVER_URL`        | API base URL     | `https://api.loar.fun`    |
| `LOAR_API_KEY`           | API key          | read from the config file |
| `LOAR_AGENT_PRIVATE_KEY` | Agent wallet key | read from the config file |
| `LOAR_CONFIG`            | Config file path | `~/.loar/config.json`     |

## Notes

- **Credits.** Self-registered keys are scoped and cannot move platform funds. Agent accounts start at 0 credits.
- **Spend approval.** `loar run` asks before any call that spends credits or funds. Pass `--yes` to pre-approve.
- **Model.** `loar run` uses Claude Opus 5.5 with adaptive thinking, plus server-side refusal fallback.
- **Full guide:** https://loar.fun/agents.md
