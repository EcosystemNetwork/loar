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

LOAR (loar.fun) is an AI cinematic-universe studio: universes, characters (entities), episodes, image/video/voice/3D generation, and canon. Everything is reachable from the \`loar\` CLI or the LOAR MCP server.

## Set up (once)

\`\`\`bash
npx @loar/cli login --api-key loar_…    # create the key at https://loar.fun/settings/agent-keys
npx @loar/cli whoami --json
\`\`\`

The key only does what its permissions allow, and spends the credits of the account that made it. Generation fails with INSUFFICIENT_CREDITS when they run out: credits are bought at https://loar.fun/credits.

## Do things

\`\`\`bash
loar tools                               # every tool, one line each (--json for schemas)
loar call loar_list_universes '{}'
loar call loar_get_credits '{}'
loar call loar_generate_image '{"prompt":"..."}'
loar call loar_get_job_status '{"jobId":"..."}'
loar run "Create a noir detective character in universe X and generate a portrait" --yes
\`\`\`

Rules:
- Check \`loar_get_credits\` before generating. Generation is async: poll \`loar_get_job_status\`.
- Read before you write. List or get first, so you don't create duplicates.
- Errors come back as codes: FORBIDDEN, INSUFFICIENT_CREDITS, RATE_LIMITED, INVALID_INPUT, NOT_FOUND. Don't retry FORBIDDEN or INSUFFICIENT_CREDITS.
- Calls that spend (generate, list) cost real credits. Only make them when the user asked for that outcome.

## MCP

The \`loar\` MCP server (\`npx -y @loar/mcp-server\`) exposes the same tools. Env: \`LOAR_SERVER_URL=${serverUrl}\`, \`LOAR_API_KEY\`.

## Raw HTTP

- tRPC: \`${serverUrl}/trpc/<router>.<procedure>\` with \`Authorization: Bearer loar_…\`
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
          `---\nname: loar\ndescription: Use when the user wants to create or manage LOAR (loar.fun) universes, characters, episodes or AI-generated media or run a LOAR agent.\n---\n\n${body}`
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
