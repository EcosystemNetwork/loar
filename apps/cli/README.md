# @loar/cli

Agent-native CLI for [LOAR](https://loar.fun). Call every LOAR tool from a script or an AI agent, or run an autonomous Claude agent.

```bash
npx @loar/cli login --api-key loar_…      # create the key at https://loar.fun/settings/agent-keys
loar whoami --json
loar tools
loar call loar_get_credits '{}'
loar run "Create a character in universe <id> and generate a portrait" --yes   # needs ANTHROPIC_API_KEY
loar skills install --agent all           # Claude Code / Cursor / Codex
```

## Environment overrides

| Variable          | Purpose          | Default                   |
| ----------------- | ---------------- | ------------------------- |
| `LOAR_SERVER_URL` | API base URL     | `https://api.loar.fun`    |
| `LOAR_API_KEY`    | API key          | read from the config file |
| `LOAR_CONFIG`     | Config file path | `~/.loar/config.json`     |

## Notes

- **Credits.** The CLI spends the credits of the account that made the key. Buy more at https://loar.fun/credits.
- **Spend approval.** `loar run` asks before any call that spends credits. Pass `--yes` to pre-approve.
- **Model.** `loar run` uses Claude Opus 5.5 with adaptive thinking, plus server-side refusal fallback.
- **Full guide:** https://loar.fun/agents.md
