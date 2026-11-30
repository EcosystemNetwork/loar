/**
 * `loar run "<goal>"` — autonomous LOAR agent on the Claude Messages API.
 *
 * Claude plans and calls LOAR's MCP tools (the same ALL_TOOLS the MCP server
 * exposes) in a manual tool-use loop until the goal is done. Every tool call
 * is a real LOAR API call made with this agent's API key, so the server's
 * scope + credit checks still apply.
 *
 * Spend gate: tools that cost credits or move money need approval. On a TTY
 * the CLI asks y/N per call; `--yes` pre-approves; with neither, the call is
 * refused and Claude is told why, so it can re-plan.
 */
import Anthropic from '@anthropic-ai/sdk';
import { createInterface } from 'node:readline/promises';
import { ALL_TOOLS, LoarClient, LoarApiError } from '@loar/mcp-server';

export type ToolDefinition = (typeof ALL_TOOLS)[number];

export const MODEL = 'claude-opus-5-5';

/** Tools that spend credits, mint, trade, pay, or create credentials. */
const SPEND_RE =
  /(buy_credits|generate|asset_pack|worldbuild|seed_from_url|mint|create_listing|swap|arc_pay|create_api_key|run_pipeline|create_content|record_collab_episode)/;

export function isSpendingTool(name: string): boolean {
  return SPEND_RE.test(name);
}

const SYSTEM = `You are an autonomous production agent on LOAR (loar.fun), an AI cinematic-universe studio. You act through LOAR tools, using this agent's own account and credits.

How to work:
- Plan briefly, then act. Read before you write: list or get universes, entities and agents before creating duplicates.
- Check credits with loar_get_credits before any generation. If credits are short and loar_buy_credits is available, buy the smallest package that covers the work (the operator approves each purchase). Otherwise stop and say how many credits are needed.
- Generation is asynchronous. After starting a job, poll loar_get_job_status until it finishes or fails. Do not start the same job twice.
- If a tool call is refused for approval, choose a cheaper path or stop and explain. Do not retry the same call.
- If a tool returns FORBIDDEN or INSUFFICIENT_CREDITS, it will keep failing. Report it instead of looping.
- Finish with a short report: what you created (ids and URLs), what failed, and what is left to do.`;

function toolDefs(list: ToolDefinition[]): Anthropic.Tool[] {
  return list.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
}

function brief(args: unknown): string {
  const s = JSON.stringify(args);
  return s.length > 160 ? s.slice(0, 157) + '...' : s;
}

const MAX_RESULT_CHARS = 60_000;

export interface RunOptions {
  goal: string;
  client: LoarClient;
  yes?: boolean;
  maxTurns?: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  log?: (line: string) => void;
  /** Local tools beyond the MCP set (e.g. buying credits from the agent wallet). */
  extraTools?: ToolDefinition[];
}

export interface RunResult {
  finalText: string;
  turns: number;
  toolCalls: number;
  stopReason: string | null;
}

export async function runAgent(opts: RunOptions): Promise<RunResult> {
  const log = opts.log ?? ((l: string) => process.stderr.write(l + '\n'));
  const anthropic = new Anthropic();
  const all = [...ALL_TOOLS, ...(opts.extraTools ?? [])];
  const tools = toolDefs(all);
  const handlers = new Map(all.map((t) => [t.name, t]));
  const maxTurns = opts.maxTurns ?? 30;
  const interactive = process.stdin.isTTY && !opts.yes;
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stderr }) : null;

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: opts.goal }];
  let toolCalls = 0;
  let finalText = '';
  let stopReason: string | null = null;
  let turn = 0;

  async function approve(name: string, input: unknown): Promise<boolean> {
    if (!isSpendingTool(name) || opts.yes) return true;
    if (!rl) return false;
    const ans = await rl.question(
      `  ? ${name} ${brief(input)} spends credits/funds. Allow? [y/N] `
    );
    return /^y(es)?$/i.test(ans.trim());
  }

  async function execute(
    block: Anthropic.Beta.BetaToolUseBlock
  ): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
    toolCalls++;
    const def = handlers.get(block.name);
    log(`  → ${block.name} ${brief(block.input)}`);
    if (!def) {
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        is_error: true,
        content: `Unknown tool ${block.name}`,
      };
    }
    if (!(await approve(block.name, block.input))) {
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        is_error: true,
        content:
          'NOT_APPROVED: this call spends credits or funds and the operator did not approve it. Do not retry it; pick another path or stop and report.',
      };
    }
    try {
      const out = await def.handler(opts.client, (block.input ?? {}) as Record<string, unknown>);
      let text = JSON.stringify(out ?? null, null, 1);
      if (text.length > MAX_RESULT_CHARS) {
        text =
          text.slice(0, MAX_RESULT_CHARS) +
          `\n…[truncated ${text.length - MAX_RESULT_CHARS} chars]`;
      }
      return { type: 'tool_result', tool_use_id: block.id, content: text };
    } catch (err) {
      const code = err instanceof LoarApiError ? err.errorCode : 'INTERNAL_ERROR';
      const msg = err instanceof Error ? err.message : String(err);
      log(`    ✗ ${code}: ${msg.slice(0, 200)}`);
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        is_error: true,
        content: `${code}: ${msg}`,
      };
    }
  }

  try {
    while (turn < maxTurns) {
      turn++;
      const response = await anthropic.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: opts.effort ?? 'high' },
        cache_control: { type: 'ephemeral' },
        system: SYSTEM,
        tools,
        messages,
      } as Anthropic.Beta.MessageCreateParamsNonStreaming);

      // Append the full content (thinking blocks included, unchanged).
      messages.push({ role: 'assistant', content: response.content });
      stopReason = response.stop_reason;

      for (const b of response.content) {
        if (b.type === 'text' && b.text.trim()) {
          finalText = b.text;
          log(b.text.trim());
        }
      }

      if (response.stop_reason === 'refusal') {
        log(
          `[refused${response.stop_details?.category ? `: ${response.stop_details.category}` : ''}]`
        );
        break;
      }
      if (response.stop_reason === 'pause_turn') continue;
      if (response.stop_reason !== 'tool_use') break; // end_turn, max_tokens, stop_sequence

      const uses = response.content.filter(
        (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use'
      );
      // Approval prompts must not interleave, so spending calls run one at a
      // time; free calls run in parallel. All results go back in ONE message.
      const results = new Array<Anthropic.Beta.BetaToolResultBlockParam>(uses.length);
      await Promise.all(
        uses.map(async (u, i) => {
          if (!isSpendingTool(u.name)) results[i] = await execute(u);
        })
      );
      for (let i = 0; i < uses.length; i++) {
        if (!results[i]) results[i] = await execute(uses[i]);
      }
      messages.push({ role: 'user', content: results });
    }
    if (turn >= maxTurns && stopReason === 'tool_use') {
      log(`[stopped: hit --max-turns ${maxTurns}]`);
    }
  } finally {
    rl?.close();
  }

  return { finalText, turns: turn, toolCalls, stopReason };
}
