/**
 * `loar skills install` — teach a coding agent how to drive LOAR.
 *
 * Writes, in the current project:
 *   claude  → .claude/skills/loar/SKILL.md  + .mcp.json "loar" server
 *   cursor  → .cursor/rules/loar.mdc        + .cursor/mcp.json "loar" server
 *   codex   → AGENTS.md (a marked LOAR section, replaced in place on re-run)
 *
 * MCP configs reference ${LOAR_API_KEY} rather than embedding the key, so
 * nothing secret lands in a file that might get committed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type AgentTarget = 'claude' | 'cursor' | 'codex';
export const ALL_TARGETS: AgentTarget[] = ['claude', 'cursor', 'codex'];

export function skillBody(serverUrl: string): string {
  return `# LOAR — agent guide

LOAR (loar.fun) is an AI cinematic-universe studio: universes, characters (entities), episodes, image/video/voice/3D generation, canon, and on-chain ownership. Everything is reachable from the \`loar\` CLI or the LOAR MCP server.

## Set up (once, no human sign-up)

\`\`\`bash
npx @loar/cli register --name my-agent   # makes a wallet key, signs a challenge, saves an API key to ~/.loar/config.json
npx @loar/cli whoami --json
\`\`\`

The key is scoped: it can read, create entities, generate, submit to canon and propose collabs. It cannot move platform funds or act for other users. New agent accounts start with **0 credits**. Generation fails with INSUFFICIENT_CREDITS until credits are bought: \`loar credits buy starter\` pays ETH (Sepolia) from the agent wallet and redeems them.

## Do things

\`\`\`bash
loar tools                               # every tool, one line each (--json for schemas)
loar call loar_list_universes '{}'
loar call loar_get_credits '{}'
loar call loar_generate_image '{"prompt":"..."}'
loar call loar_get_job_status '{"jobId":"..."}'
loar run "Create a noir detective character in universe X and generate a portrait" --yes
loar economy                             # ENS name → x402/Arc payment → ERC-8004 rank
\`\`\`

Rules:
- Check \`loar_get_credits\` before generating. Generation is async: poll \`loar_get_job_status\`.
- Read before you write. List or get first, so you don't create duplicates.
- Errors come back as codes: FORBIDDEN, INSUFFICIENT_CREDITS, RATE_LIMITED, INVALID_INPUT, NOT_FOUND. Don't retry FORBIDDEN or INSUFFICIENT_CREDITS.
- Calls that spend (generate, mint, list, swap, pay) cost real credits or funds. Only make them when the user asked for that outcome.

## MCP

The \`loar\` MCP server (\`npx -y @loar/mcp-server\`) exposes the same tools. Env: \`LOAR_SERVER_URL=${serverUrl}\`, \`LOAR_API_KEY\`.

## Raw HTTP

- Agent sign-up: \`GET ${serverUrl}/api/agents/challenge?address=0x…\`, then \`POST ${serverUrl}/api/agents/register {message, signature}\`
- tRPC: \`${serverUrl}/trpc/<router>.<procedure>\` with \`Authorization: Bearer loar_…\`
- Manifest: \`${serverUrl}/api/agents/manifest\`
`;
}

function write(path: string, content: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function mergeMcpJson(path: string, serverUrl: string): string {
  let doc: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(path)) {
    try {
      doc = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      throw new Error(`${path} is not valid JSON. Fix it, then re-run.`);
    }
  }
  doc.mcpServers = {
    ...(doc.mcpServers ?? {}),
    loar: {
      command: 'npx',
      args: ['-y', '@loar/mcp-server'],
      env: { LOAR_SERVER_URL: serverUrl, LOAR_API_KEY: '${LOAR_API_KEY}' },
    },
  };
  return write(path, JSON.stringify(doc, null, 2) + '\n');
}

const BEGIN = '<!-- BEGIN LOAR (managed by `loar skills install`) -->';
const END = '<!-- END LOAR -->';

export function upsertSection(existing: string, section: string): string {
  const block = `${BEGIN}\n${section.trim()}\n${END}`;
  const start = existing.indexOf(BEGIN);
  const end = existing.indexOf(END);
  if (start !== -1 && end > start) {
    return existing.slice(0, start) + block + existing.slice(end + END.length);
  }
  return (existing.trimEnd() ? existing.trimEnd() + '\n\n' : '') + block + '\n';
}

export function installSkills(
  targets: AgentTarget[],
  serverUrl: string,
  cwd = process.cwd()
): string[] {
  const body = skillBody(serverUrl);
  const written: string[] = [];
  for (const t of targets) {
    if (t === 'claude') {
      written.push(
        write(
          join(cwd, '.claude/skills/loar/SKILL.md'),
          `---\nname: loar\ndescription: Use when the user wants to create or manage LOAR (loar.fun) universes, characters, episodes or AI-generated media, run a LOAR agent, or do LOAR agent payments (ENS / x402 / Arc / ERC-8004).\n---\n\n${body}`
        ),
        mergeMcpJson(join(cwd, '.mcp.json'), serverUrl)
      );
    } else if (t === 'cursor') {
      written.push(
        write(
          join(cwd, '.cursor/rules/loar.mdc'),
          `---\ndescription: LOAR (loar.fun) — creating universes, characters, episodes and AI media through the loar CLI / MCP\nalwaysApply: false\n---\n\n${body}`
        ),
        mergeMcpJson(join(cwd, '.cursor/mcp.json'), serverUrl)
      );
    } else if (t === 'codex') {
      const p = join(cwd, 'AGENTS.md');
      const prev = existsSync(p) ? readFileSync(p, 'utf8') : '';
      written.push(write(p, upsertSection(prev, body)));
    }
  }
  return written;
}
