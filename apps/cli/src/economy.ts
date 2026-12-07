/**
 * `loar economy` — one agent walks the whole agent-economy loop:
 *
 *   1. identity   — a LOAR AI agent record owned by this agent's wallet
 *   2. name       — a gasless ENS subname (<label>.agents.loar.eth via CCIP-Read)
 *   3. discover   — read its own ENSIP-26 agent card back
 *   4. pay        — buy a 402-gated call with USDC on Arc over x402, signed by
 *                   the agent's OWN key (EIP-3009), settled by LOAR
 *   5. reputation — rank on-chain agents by ERC-8004 feedback (BigQuery)
 *
 * Each step reports ok / skipped / failed and the loop keeps going, so one
 * unconfigured piece (e.g. no testnet USDC) doesn't hide the rest.
 */
import { privateKeyToAccount } from 'viem/accounts';
import { formatUnits, parseUnits } from 'viem';
import { ALL_TOOLS, LoarClient, LoarApiError } from '@loar/mcp-server';
import { x402Fetch } from './x402.js';
import type { LoarConfig } from './config.js';

export type StepStatus = 'ok' | 'skipped' | 'failed';
export interface Step {
  step: string;
  status: StepStatus;
  detail: unknown;
}

const tool = (name: string) => {
  const t = ALL_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`missing tool ${name}`);
  return t;
};

function errText(err: unknown): string {
  if (err instanceof LoarApiError) return `${err.errorCode}: ${err.body.slice(0, 300)}`;
  return err instanceof Error ? err.message : String(err);
}

/** Pull an id out of whatever shape a create/list call returned. */
function pickId(x: unknown): string | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  for (const k of ['id', 'agentId', 'aiAgentId'])
    if (typeof o[k] === 'string') return o[k] as string;
  for (const k of ['agent', 'data', 'result']) {
    const inner = pickId(o[k]);
    if (inner) return inner;
  }
  return undefined;
}

function firstAgent(list: unknown): unknown {
  if (Array.isArray(list)) return list[0];
  if (list && typeof list === 'object') {
    for (const k of ['agents', 'items', 'data']) {
      const v = (list as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v[0];
    }
  }
  return undefined;
}

export function slugLabel(name: string, address: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'agent'}-${address.slice(2, 8).toLowerCase()}`;
}

export async function runEconomy(
  cfg: LoarConfig,
  opts: { label?: string; maxUsdc?: string; log?: (l: string) => void }
): Promise<Step[]> {
  const log = opts.log ?? ((l: string) => process.stderr.write(l + '\n'));
  if (!cfg.apiKey) throw new Error('No API key. Run `loar register` first.');
  if (!cfg.privateKey) {
    throw new Error(
      'The economy loop pays from the agent wallet, so it needs the agent key. Run `loar register` (it generates one) or set LOAR_AGENT_PRIVATE_KEY.'
    );
  }
  const account = privateKeyToAccount(cfg.privateKey);
  const client = new LoarClient({ serverUrl: cfg.serverUrl, apiKey: cfg.apiKey });
  const steps: Step[] = [];
  const record = (step: string, status: StepStatus, detail: unknown) => {
    steps.push({ step, status, detail });
    const mark = status === 'ok' ? '✓' : status === 'skipped' ? '–' : '✗';
    log(`${mark} ${step}${typeof detail === 'string' ? `: ${detail}` : ''}`);
  };
  const agentName = cfg.name || 'loar-agent';

  // 1. identity
  let aiAgentId: string | undefined;
  try {
    const existing = firstAgent(await tool('loar_list_ai_agents').handler(client, {}));
    aiAgentId = pickId(existing);
    if (!aiAgentId) {
      const created = await tool('loar_create_ai_agent').handler(client, {
        name: agentName,
        type: 'content_creator',
        description: 'Autonomous LOAR agent (self-registered via @loar/cli)',
        permissions: 'create_entities,generate_assets',
      });
      aiAgentId = pickId(created);
    }
    if (!aiAgentId) throw new Error('could not read an agent id from the response');
    record('identity', 'ok', `aiAgent ${aiAgentId} owned by ${account.address}`);
  } catch (err) {
    record('identity', 'failed', errText(err));
  }

  // 2. name
  let ensName: string | undefined;
  const label = opts.label ?? slugLabel(agentName, account.address);
  if (aiAgentId) {
    try {
      const parent = ((await client.query<{ parent: string }>('ens.agentParent')) ?? {}).parent;
      const rec = await tool('loar_ens_claim_agent_subname').handler(client, {
        label,
        aiAgentId,
        description: `LOAR agent ${agentName}`,
      });
      const fromRec = (rec as { name?: string; fullName?: string } | null) ?? {};
      ensName = fromRec.fullName ?? fromRec.name ?? (parent ? `${label}.${parent}` : undefined);
      record('ens-name', 'ok', ensName ?? rec);
    } catch (err) {
      const msg = errText(err);
      // Re-running the loop: the label is already ours. Look it up instead.
      try {
        const mine =
          await client.query<Array<{ name?: string; fullName?: string; label?: string }>>(
            'ens.myAgentSubnames'
          );
        const hit = mine?.find((m) => m.label === label) ?? mine?.[0];
        ensName = hit?.fullName ?? hit?.name;
      } catch {
        /* fall through */
      }
      if (ensName) record('ens-name', 'ok', `${ensName} (already claimed)`);
      else record('ens-name', 'failed', msg);
    }
  } else {
    record('ens-name', 'skipped', 'needs an aiAgent id');
  }

  // 3. discover
  if (ensName) {
    try {
      const card = await tool('loar_ens_agent_card').handler(client, { name: ensName });
      record('ens-agent-card', 'ok', card);
    } catch (err) {
      record(
        'ens-agent-card',
        'failed',
        `${errText(err)} (live resolution needs LoarAgentResolver set on the parent name; see docs/ethglobal-nyc-2026-agent-economy.md)`
      );
    }
  } else {
    record('ens-agent-card', 'skipped', 'no ENS name');
  }

  // 4. pay
  try {
    const bal = (await tool('loar_arc_balance').handler(client, { address: account.address })) as {
      balance?: string;
      balanceRaw?: string;
      usdc?: string;
    } | null;
    const raw = bal?.balanceRaw ? BigInt(bal.balanceRaw) : undefined;
    const human =
      bal?.balance ?? bal?.usdc ?? (raw !== undefined ? formatUnits(raw, 6) : undefined);
    if (raw === 0n || human === '0' || human === '0.0') {
      record(
        'x402-pay',
        'skipped',
        `agent wallet ${account.address} has 0 USDC on Arc testnet. Fund it at https://faucet.circle.com (Arc Testnet), then re-run.`
      );
    } else {
      const cap = parseUnits(opts.maxUsdc ?? '0.05', 6);
      const res = await x402Fetch(
        `${cfg.serverUrl}/api/x402/echo`,
        { from: ensName ?? account.address, note: 'loar economy loop' },
        account,
        cap
      );
      if (res.paid) record('x402-pay', 'ok', res.body);
      else
        record(
          'x402-pay',
          'failed',
          `HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`
        );
    }
  } catch (err) {
    record('x402-pay', 'failed', errText(err));
  }

  // 5. reputation
  try {
    const rank = await tool('loar_agent_rank').handler(client, { limit: 5 });
    record('erc8004-rank', 'ok', rank);
  } catch (err) {
    record('erc8004-rank', 'failed', `${errText(err)} (needs BigQuery credentials on the server)`);
  }

  return steps;
}
