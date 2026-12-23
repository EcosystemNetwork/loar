/**
 * Hand the $LOAR Token-2022 *extension* authorities to the multisig (or revoke
 * them). `spl-token authorize` covers mint + freeze; this covers the rest:
 *
 *   - PausableConfig.authority      (can pause every transfer)
 *   - MetadataPointer.authority     (can repoint the metadata account)
 *   - TokenMetadata.updateAuthority (can rewrite name / symbol / uri)
 *
 * Dry-run by default: prints the current holder and the planned change for
 * each authority. Pass `--execute` to send. Each change must be signed by the
 * current holder (TOKEN_AUTHORITY_KEYPAIR, default ~/.config/solana/id.json).
 *
 * Usage:
 *   pnpm tsx apps/server/scripts/solana/transfer-loar-mint-authorities.ts \
 *     <mint> <new-authority | --revoke> [--execute] [--only pausable,pointer,metadata]
 *
 * Revoking TokenMetadata.updateAuthority makes the name/symbol/uri permanent.
 * Prefer handing it to the multisig unless that is the intent.
 *
 * Afterwards verify with check-loar-mint.ts --expect <new-authority>.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import {
  AuthorityType,
  TOKEN_2022_PROGRAM_ID,
  setAuthority,
  tokenMetadataUpdateAuthority,
} from '@solana/spl-token';
import { readMintAuthorities, type AuthorityName } from '../../src/lib/solana-mint-authorities';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../../.env') });

const KEYS: Record<string, AuthorityName> = {
  pausable: 'pausableConfig.authority',
  pointer: 'metadataPointer.authority',
  metadata: 'tokenMetadata.updateAuthority',
};

async function main() {
  const [mintArg, targetArg] = process.argv
    .slice(2)
    .filter((a) => !a.startsWith('--') || a === '--revoke');
  if (!mintArg || !targetArg) {
    console.error(
      'usage: transfer-loar-mint-authorities.ts <mint> <new-authority|--revoke> [--execute]'
    );
    process.exit(1);
  }
  const execute = process.argv.includes('--execute');
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1].split(',') : Object.keys(KEYS);
  const target = targetArg === '--revoke' ? null : new PublicKey(targetArg);

  const rpcUrl =
    process.env.SOLANA_CLUSTER === 'mainnet'
      ? process.env.SOLANA_RPC_URL_MAINNET || process.env.SOLANA_RPC_URL
      : process.env.SOLANA_RPC_URL_DEVNET || process.env.SOLANA_RPC_URL;
  if (!rpcUrl) throw new Error('set SOLANA_RPC_URL_{DEVNET,MAINNET} or SOLANA_RPC_URL');
  const conn = new Connection(rpcUrl, 'confirmed');
  const mint = new PublicKey(mintArg);
  const { entries } = await readMintAuthorities(conn, mint);

  const keyPath = process.env.TOKEN_AUTHORITY_KEYPAIR || `${homedir()}/.config/solana/id.json`;
  const signer = execute
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, 'utf-8'))))
    : null;

  for (const key of only) {
    const name = KEYS[key];
    if (!name) throw new Error(`unknown --only entry ${key}`);
    const e = entries.find((x) => x.name === name)!;
    const to = target?.toBase58() ?? 'null (revoke)';
    if (!e.present) {
      console.log(`- ${name}: extension not on mint — skip`);
      continue;
    }
    if (e.authority === (target?.toBase58() ?? null)) {
      console.log(`✓ ${name}: already ${to}`);
      continue;
    }
    if (e.authority === null) {
      console.log(`✓ ${name}: already revoked — cannot be reassigned`);
      continue;
    }
    console.log(`→ ${name}: ${e.authority} → ${to}${execute ? '' : '  (dry-run)'}`);
    if (!execute || !signer) continue;
    if (signer.publicKey.toBase58() !== e.authority) {
      throw new Error(
        `${name} is held by ${e.authority}, not the loaded keypair ${signer.publicKey.toBase58()}`
      );
    }
    const sig =
      name === 'tokenMetadata.updateAuthority'
        ? await tokenMetadataUpdateAuthority(
            conn,
            signer,
            mint,
            signer,
            target,
            [],
            undefined,
            TOKEN_2022_PROGRAM_ID
          )
        : await setAuthority(
            conn,
            signer,
            mint,
            signer,
            name === 'pausableConfig.authority'
              ? AuthorityType.PausableConfig
              : AuthorityType.MetadataPointer,
            target,
            [],
            undefined,
            TOKEN_2022_PROGRAM_ID
          );
    console.log(`  tx ${sig}`);
  }
  if (!execute) console.log('\nDry-run only. Re-run with --execute to send.');
}

main().catch((err) => {
  console.error('transfer failed:', err);
  process.exit(1);
});
