#!/usr/bin/env node
/**
 * loar — agent-native CLI for LOAR.
 *
 *   loar register [--name N] [--server URL]   headless sign-up → API key
 *   loar login --api-key loar_…               use an existing key
 *   loar whoami [--json]
 *   loar tools [--json]
 *   loar call <tool> [json-args]
 *   loar run "<goal>" [--yes] [--max-turns N] [--effort high]
 *   loar economy [--label L] [--max-usdc 0.05] [--json]
 *   loar skills install [--agent claude|cursor|codex|all]
 *   loar gpu start | status | connect | check          render your clips on your own GPU
 *   loar gpu voice install <engine> | status           voice (Kokoro, Chatterbox) on your GPU
 *   loar gpu blender install | status                  3D storyboards on your GPU
 */
import { parseArgs } from 'node:util';
import { ALL_TOOLS, LoarClient, LoarApiError } from '@loar/mcp-server';
import { loadConfig, saveConfig, requireApiKey, configPath } from './config.js';
import { register } from './register.js';
import { runAgent } from './run.js';
import { runEconomy } from './economy.js';
import { buyCredits, getBalance, listPackages, redeemCredits, CHAINS } from './credits.js';
import type { ToolDefinition } from './run.js';
import { connectGpu, describeHost, hostInfo, inspectComfy, startGpu } from './gpu.js';
import { blenderReady, installBlender } from './gpu-blender.js';
import { installVoice, VOICE_ENGINES, voiceReady, type VoiceEngine } from './gpu-voice.js';
import { installSkills, ALL_TARGETS, type AgentTarget } from './skills.js';

const HELP = `loar — drive LOAR (loar.fun) from any agent

  register [--name N] [--server URL]   Make an agent wallet, sign in headlessly, save an API key
  login --api-key loar_…               Use an existing API key
  whoami [--json]                      Who this key acts as
  tools [--json]                       List every LOAR tool
  call <tool> [json]                   Call one tool, print JSON
  run "<goal>" [--yes] [--max-turns N] [--effort low|medium|high|xhigh|max]
                                       Autonomous Claude agent over all LOAR tools
                                       (needs ANTHROPIC_API_KEY or \`ant auth login\`)
  economy [--label L] [--max-usdc A] [--json]
                                       ENS name → x402/Arc payment → ERC-8004 rank
  credits                              Balance + packages
  credits buy <pkg> [--chain sepolia|mainnet] [--yes]
                                       Pay ETH from the agent wallet, then redeem credits
  credits redeem <pkg> --tx 0x… [--chain C]
                                       Redeem an ETH payment already sent
  skills install [--agent claude|cursor|codex|all]
                                       Teach Claude Code / Cursor / Codex to use LOAR
  gpu start [--name N] [--comfy-url URL]
                                       Render your LOAR clips on this GPU via ComfyUI
                                       (opens your browser to connect it the first time)
  gpu connect [--name N] [--no-browser]
                                       Connect this machine again, e.g. to another account
  gpu status                           Show sharing status and what this GPU has earned
  gpu check [--comfy-url URL]          Check ComfyUI has the models it needs
  gpu voice install kokoro|chatterbox  Set up a voice engine for your own GPU (needs uv)
  gpu voice status                     Show which voice engines are ready
  gpu blender install                  Render your 3D storyboards on this NVIDIA GPU (needs uv)
  gpu blender status                   Show whether storyboards are ready

Config: ${configPath()}  (env overrides: LOAR_SERVER_URL, LOAR_API_KEY, LOAR_AGENT_PRIVATE_KEY)
`;

function out(x: unknown) {
  process.stdout.write(JSON.stringify(x, null, 2) + '\n');
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      server: { type: 'string' },
      'api-key': { type: 'string' },
      json: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      'max-turns': { type: 'string' },
      effort: { type: 'string' },
      label: { type: 'string' },
      'max-usdc': { type: 'string' },
      agent: { type: 'string' },
      chain: { type: 'string' },
      tx: { type: 'string' },
      'comfy-url': { type: 'string' },
      'no-browser': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, ...rest] = positionals;
  if (!cmd || values.help || cmd === 'help') {
    process.stdout.write(HELP);
    return 0;
  }

  const cfg = loadConfig();
  if (values.server) cfg.serverUrl = values.server.replace(/\/$/, '');
  const client = () => new LoarClient({ serverUrl: cfg.serverUrl, apiKey: requireApiKey(cfg) });

  switch (cmd) {
    case 'register': {
      const r = await register({ name: values.name, serverUrl: values.server });
      const summary = {
        address: r.cfg.address,
        server: r.cfg.serverUrl,
        apiKeyPrefix: r.cfg.apiKey?.slice(0, 16),
        expiresAt: r.cfg.keyExpiresAt,
        config: r.path,
        generatedWallet: r.generatedKey,
      };
      if (values.json) out(summary);
      else {
        process.stdout.write(
          `Registered ${r.cfg.address} on ${r.cfg.serverUrl}\nSaved to ${r.path} (0600)\n`
        );
        if (r.generatedKey) {
          process.stdout.write(
            'A new agent wallet key was generated and saved there. Back it up: it owns this account.\n'
          );
        }
      }
      return 0;
    }
    case 'login': {
      const key = values['api-key'];
      if (!key?.startsWith('loar_')) throw new Error('--api-key loar_… is required');
      cfg.apiKey = key;
      process.stdout.write(`Saved to ${saveConfig(cfg)}\n`);
      return 0;
    }
    case 'whoami': {
      const me = await client().query<{ user?: { uid: string; address?: string } }>('privateData');
      const info = {
        server: cfg.serverUrl,
        uid: me?.user?.uid,
        address: me?.user?.address ?? cfg.address,
      };
      if (values.json) out(info);
      else process.stdout.write(`${info.address ?? info.uid} @ ${info.server}\n`);
      return 0;
    }
    case 'tools': {
      if (values.json)
        out(
          ALL_TOOLS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          }))
        );
      else
        for (const t of ALL_TOOLS)
          process.stdout.write(`${t.name.padEnd(34)} ${t.description.split('. ')[0]}\n`);
      return 0;
    }
    case 'call': {
      const [toolName, rawArgs] = rest;
      const t = ALL_TOOLS.find((x) => x.name === toolName);
      if (!t) throw new Error(`Unknown tool "${toolName}". Run \`loar tools\`.`);
      let args: Record<string, unknown> = {};
      if (rawArgs) {
        try {
          args = JSON.parse(rawArgs);
        } catch {
          throw new Error('Tool args must be a JSON object, e.g. \'{"limit":5}\'');
        }
      }
      out(await t.handler(client(), args));
      return 0;
    }
    case 'run': {
      const goal = rest.join(' ').trim();
      if (!goal) throw new Error('Usage: loar run "<goal>"');
      const effort = values.effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined;
      const res = await runAgent({
        goal,
        client: client(),
        yes: values.yes,
        maxTurns: values['max-turns'] ? Number(values['max-turns']) : undefined,
        effort,
        extraTools: cfg.privateKey ? [buyCreditsTool(values.chain ?? 'sepolia')] : [],
      });
      if (values.json) out(res);
      return res.stopReason === 'refusal' ? 2 : 0;
    }
    case 'economy': {
      requireApiKey(cfg);
      const steps = await runEconomy(cfg, { label: values.label, maxUsdc: values['max-usdc'] });
      if (values.json) out(steps);
      return steps.some((s) => s.status === 'failed') ? 1 : 0;
    }
    case 'credits': {
      const sub = rest[0];
      if (!sub) {
        const [balance, packages] = await Promise.all([
          getBalance(client()),
          listPackages(client()),
        ]);
        if (values.json) out({ balance, packages });
        else {
          process.stdout.write(`balance: ${JSON.stringify(balance)}\n`);
          for (const p of packages) {
            process.stdout.write(
              `${p.id.padEnd(12)} ${String(p.credits + p.bonusCredits).padStart(6)} credits  $${p.fiatPriceUsd}\n`
            );
          }
        }
        return 0;
      }
      if (sub === 'buy') {
        const packageId = rest[1];
        if (!packageId) {
          throw new Error('Usage: loar credits buy <packageId> [--chain sepolia|mainnet]');
        }
        if (values.chain === 'mainnet' && !values.yes) {
          throw new Error('Mainnet spends real ETH. Re-run with --yes to confirm.');
        }
        out(await buyCredits(cfg, client(), { packageId, chain: values.chain }));
        return 0;
      }
      if (sub === 'redeem') {
        const packageId = rest[1];
        if (!packageId || !values.tx) {
          throw new Error('Usage: loar credits redeem <packageId> --tx 0x…');
        }
        out(await redeemCredits(client(), { packageId, txHash: values.tx, chain: values.chain }));
        return 0;
      }
      throw new Error('Usage: loar credits [buy <pkg> | redeem <pkg> --tx 0x…]');
    }
    case 'skills': {
      if (rest[0] !== 'install')
        throw new Error('Usage: loar skills install [--agent claude|cursor|codex|all]');
      const a = values.agent ?? 'all';
      const targets: AgentTarget[] =
        a === 'all'
          ? ALL_TARGETS
          : (a.split(',') as AgentTarget[]).filter((x) => ALL_TARGETS.includes(x));
      if (targets.length === 0)
        throw new Error(`--agent must be one of ${ALL_TARGETS.join(', ')}, all`);
      for (const p of installSkills(targets, cfg.serverUrl)) process.stdout.write(`wrote ${p}\n`);
      process.stdout.write(
        'MCP configs read LOAR_API_KEY from the environment. Export it before starting your agent.\n'
      );
      return 0;
    }
    case 'gpu': {
      const comfyUrl = (
        values['comfy-url'] ??
        process.env.COMFYUI_BASE_URL ??
        'http://127.0.0.1:8188'
      ).replace(/\/$/, '');
      const stop = new AbortController();
      process.once('SIGINT', () => stop.abort());
      process.once('SIGTERM', () => stop.abort());
      const connect = async () => {
        cfg.gpu = await connectGpu(cfg.serverUrl, {
          name: values.name,
          signal: stop.signal,
          log: (s) => process.stdout.write(`${s}\n`),
          ...(values['no-browser'] ? { open: () => {} } : {}),
        });
        process.stdout.write(`Connected. Saved to ${saveConfig(cfg)}\n`);
        return cfg.gpu;
      };
      if (rest[0] === 'connect') {
        await connect();
        process.stdout.write('Now run: loar gpu start\n');
        return 0;
      }
      if (rest[0] === 'check') {
        const info = await inspectComfy(comfyUrl);
        if (values.json) out(info);
        else {
          process.stdout.write(
            `${info.gpuName ?? 'Unknown GPU'}, ${info.vramMb ?? '?'} MB\n` +
              (info.missing.length
                ? `Missing:\n  - ${info.missing.join('\n  - ')}\n`
                : 'Ready.\n') +
              (info.missingForSharing.length
                ? `Only needed to render other people's clips:\n  - ${info.missingForSharing.join('\n  - ')}\n`
                : '')
          );
        }
        return info.missing.length ? 1 : 0;
      }
      if (rest[0] === 'status') {
        if (!cfg.gpu) throw new Error('This machine is not connected. Run: loar gpu connect');
        const info = await hostInfo(cfg.gpu);
        if (values.json) out(info);
        else process.stdout.write(`${describeHost(info)}\n`);
        return 0;
      }
      if (rest[0] === 'voice') {
        if (rest[1] === 'install' && VOICE_ENGINES.includes(rest[2] as VoiceEngine)) {
          await installVoice(rest[2] as VoiceEngine, (s) => process.stdout.write(`${s}\n`));
          process.stdout.write('Restart `loar gpu start` so LOAR sees it.\n');
          return 0;
        }
        if (rest[1] === 'status') {
          for (const e of VOICE_ENGINES) {
            process.stdout.write(`${e}: ${voiceReady(e) ? 'ready' : 'not installed'}\n`);
          }
          return 0;
        }
        throw new Error(`Usage: loar gpu voice install ${VOICE_ENGINES.join('|')} | status`);
      }
      if (rest[0] === 'blender') {
        if (rest[1] === 'install') {
          await installBlender((s) => process.stdout.write(`${s}\n`));
          process.stdout.write('Restart `loar gpu start` so LOAR sees it.\n');
          return 0;
        }
        if (rest[1] === 'status') {
          process.stdout.write(`storyboards: ${blenderReady() ? 'ready' : 'not installed'}\n`);
          return 0;
        }
        throw new Error('Usage: loar gpu blender install | status');
      }
      if (rest[0] === 'start') {
        await startGpu(cfg.gpu ?? (await connect()), {
          comfyUrl,
          signal: stop.signal,
          log: (s) => process.stdout.write(`[${new Date().toLocaleTimeString()}] ${s}\n`),
        });
        return 0;
      }
      throw new Error('Usage: loar gpu start | status | connect | check | voice | blender');
    }
    default:
      process.stderr.write(`Unknown command "${cmd}"\n\n${HELP}`);
      return 1;
  }
}

/** `loar run` tool: lets the agent fund itself, gated by the spend approval. */
function buyCreditsTool(chain: string): ToolDefinition {
  if (!CHAINS[chain]) throw new Error(`--chain must be one of ${Object.keys(CHAINS).join(', ')}`);
  return {
    name: 'loar_buy_credits',
    description: `Buy a LOAR credit package by paying ETH on ${chain} from this agent's own wallet (waits about 2 minutes for confirmations). Call loar_get_credits first and buy the smallest package that covers the planned work. Packages (credits incl. bonus): starter 100, creator 550, pro 1700, studio 6000, enterprise 25000.`,
    inputSchema: {
      type: 'object',
      properties: {
        packageId: {
          type: 'string',
          description: 'Package id',
          enum: ['starter', 'creator', 'pro', 'studio', 'enterprise'],
        },
      },
      required: ['packageId'],
    },
    handler: async (c, args) =>
      buyCredits(loadConfig(), c, { packageId: String(args.packageId), chain, log: () => {} }),
  } as ToolDefinition;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    const msg =
      err instanceof LoarApiError
        ? `${err.errorCode} (${err.status}): ${err.body.slice(0, 500)}`
        : err instanceof Error
          ? err.message
          : String(err);
    process.stderr.write(`error: ${msg}\n`);
    process.exit(1);
  }
);
