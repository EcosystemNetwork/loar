/**
 * Inspect $LOAR Token-2022 mint authorities, including extension authorities.
 *
 * Prints mint, freeze, PausableConfig, MetadataPointer and TokenMetadata
 * update authorities plus supply/decimals. Exits non-zero when:
 *   - freeze_authority is set (null is the post-bootstrap target), or
 *   - any authority is still the deployer EOA, or
 *   - `--expect <multisig>` is given and a live authority is anything else.
 *
 * Usage:
 *   pnpm tsx apps/server/scripts/solana/check-loar-mint.ts [mint] \
 *     [--deployer <pubkey>] [--expect <squads-vault>] [--warn-only]
 *
 * Env:
 *   LOAR_MINT_DEVNET      (used if no mint arg passed)
 *   SOLANA_RPC_URL_DEVNET
 *   LOAR_DEPLOYER_PUBKEY  (default deployer to flag)
 *   SQUADS_VAULT_MAINNET  (default --expect when SOLANA_CLUSTER=mainnet)
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Connection, PublicKey } from '@solana/web3.js';
import {
  evaluateAuthorities,
  readMintAuthorities,
  remediation,
} from '../../src/lib/solana-mint-authorities';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../../.env') });

/** Devnet deployer (docs/solana-mainnet-runbook.md). */
const DEFAULT_DEPLOYER = '7pawxCZ8njsvXd3ejVCGUdCVE7vskdnKecupaCgYgNhc';

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const positional = process.argv.slice(2).filter((a, i, all) => {
    if (a.startsWith('--')) return false;
    const prev = all[i - 1];
    return !(prev === '--deployer' || prev === '--expect');
  });
  const mintArg = positional[0] ?? process.env.LOAR_MINT_DEVNET;
  if (!mintArg) {
    console.error('Pass a mint address or set LOAR_MINT_DEVNET');
    process.exit(1);
  }
  const rpcUrl =
    process.env.SOLANA_RPC_URL_DEVNET ||
    process.env.SOLANA_RPC_URL ||
    'https://api.devnet.solana.com';
  const isMainnet = process.env.SOLANA_CLUSTER === 'mainnet';
  const deployer = flag('--deployer') ?? process.env.LOAR_DEPLOYER_PUBKEY ?? DEFAULT_DEPLOYER;
  const expected = flag('--expect') ?? (isMainnet ? process.env.SQUADS_VAULT_MAINNET : undefined);
  const strict = !process.argv.includes('--warn-only');

  const conn = new Connection(rpcUrl, 'confirmed');
  const mintPk = new PublicKey(mintArg);
  const { mint, entries } = await readMintAuthorities(conn, mintPk);

  console.log(`Mint:             ${mintArg}`);
  console.log(`supply:           ${mint.supply.toString()}`);
  console.log(`decimals:         ${mint.decimals}`);
  console.log(`isInitialized:    ${mint.isInitialized}`);
  console.log(`deployer:         ${deployer}`);
  console.log(`expected:         ${expected ?? '(none — only the deployer is flagged)'}`);
  console.log('');

  const findings = evaluateAuthorities(entries, { deployer, expected, strict });
  for (const f of findings) {
    const mark = f.verdict === 'ok' ? '✓' : f.verdict === 'warn' ? '!' : '✗';
    console.log(`${mark} ${f.name.padEnd(30)} ${(f.authority ?? 'null').padEnd(44)} ${f.reason}`);
  }

  const bad = findings.filter((f) => f.verdict === 'fail');
  if (bad.length > 0) {
    const target = expected ?? '<squads-vault>';
    console.error('\nFix:');
    for (const cmd of new Set(bad.map((f) => remediation(f.name, mintArg, target)))) {
      console.error(`  ${cmd}`);
    }
    process.exit(2);
  }
  console.log('\nall mint authorities OK ✓');
}

main().catch((err) => {
  console.error('check failed:', err);
  process.exit(1);
});
