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
 */
import { parseArgs } from 'node:util';
import { ALL_TOOLS, LoarClient, LoarApiError } from '@loar/mcp-server';
import { loadConfig, saveConfig, requireApiKey, configPath } from './config.js';
import { register } from './register.js';
import { runAgent } from './run.js';
import { runEconomy } from './economy.js';
import { installSkills, ALL_TARGETS } from './skills.js';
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
  skills install [--agent claude|cursor|codex|all]
                                       Teach Claude Code / Cursor / Codex to use LOAR

Config: ${configPath()}  (env overrides: LOAR_SERVER_URL, LOAR_API_KEY, LOAR_AGENT_PRIVATE_KEY)
`;
function out(x) {
    process.stdout.write(JSON.stringify(x, null, 2) + '\n');
}
async function main(argv) {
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
            help: { type: 'boolean', short: 'h' },
        },
    });
    const [cmd, ...rest] = positionals;
    if (!cmd || values.help || cmd === 'help') {
        process.stdout.write(HELP);
        return 0;
    }
    const cfg = loadConfig();
    if (values.server)
        cfg.serverUrl = values.server.replace(/\/$/, '');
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
            if (values.json)
                out(summary);
            else {
                process.stdout.write(`Registered ${r.cfg.address} on ${r.cfg.serverUrl}\nSaved to ${r.path} (0600)\n`);
                if (r.generatedKey) {
                    process.stdout.write('A new agent wallet key was generated and saved there. Back it up: it owns this account.\n');
                }
            }
            return 0;
        }
        case 'login': {
            const key = values['api-key'];
            if (!key?.startsWith('loar_'))
                throw new Error('--api-key loar_… is required');
            cfg.apiKey = key;
            process.stdout.write(`Saved to ${saveConfig(cfg)}\n`);
            return 0;
        }
        case 'whoami': {
            const me = await client().query('privateData');
            const info = { server: cfg.serverUrl, uid: me?.user?.uid, address: me?.user?.address ?? cfg.address };
            if (values.json)
                out(info);
            else
                process.stdout.write(`${info.address ?? info.uid} @ ${info.server}\n`);
            return 0;
        }
        case 'tools': {
            if (values.json)
                out(ALL_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
            else
                for (const t of ALL_TOOLS)
                    process.stdout.write(`${t.name.padEnd(34)} ${t.description.split('. ')[0]}\n`);
            return 0;
        }
        case 'call': {
            const [toolName, rawArgs] = rest;
            const t = ALL_TOOLS.find((x) => x.name === toolName);
            if (!t)
                throw new Error(`Unknown tool "${toolName}". Run \`loar tools\`.`);
            let args = {};
            if (rawArgs) {
                try {
                    args = JSON.parse(rawArgs);
                }
                catch {
                    throw new Error('Tool args must be a JSON object, e.g. \'{"limit":5}\'');
                }
            }
            out(await t.handler(client(), args));
            return 0;
        }
        case 'run': {
            const goal = rest.join(' ').trim();
            if (!goal)
                throw new Error('Usage: loar run "<goal>"');
            const effort = values.effort;
            const res = await runAgent({
                goal,
                client: client(),
                yes: values.yes,
                maxTurns: values['max-turns'] ? Number(values['max-turns']) : undefined,
                effort,
            });
            if (values.json)
                out(res);
            return res.stopReason === 'refusal' ? 2 : 0;
        }
        case 'economy': {
            requireApiKey(cfg);
            const steps = await runEconomy(cfg, { label: values.label, maxUsdc: values['max-usdc'] });
            if (values.json)
                out(steps);
            return steps.some((s) => s.status === 'failed') ? 1 : 0;
        }
        case 'skills': {
            if (rest[0] !== 'install')
                throw new Error('Usage: loar skills install [--agent claude|cursor|codex|all]');
            const a = values.agent ?? 'all';
            const targets = a === 'all' ? ALL_TARGETS : a.split(',').filter((x) => ALL_TARGETS.includes(x));
            if (targets.length === 0)
                throw new Error(`--agent must be one of ${ALL_TARGETS.join(', ')}, all`);
            for (const p of installSkills(targets, cfg.serverUrl))
                process.stdout.write(`wrote ${p}\n`);
            process.stdout.write('MCP configs read LOAR_API_KEY from the environment. Export it before starting your agent.\n');
            return 0;
        }
        default:
            process.stderr.write(`Unknown command "${cmd}"\n\n${HELP}`);
            return 1;
    }
}
main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    const msg = err instanceof LoarApiError ? `${err.errorCode} (${err.status}): ${err.body.slice(0, 500)}` : err instanceof Error ? err.message : String(err);
    process.stderr.write(`error: ${msg}\n`);
    process.exit(1);
});
