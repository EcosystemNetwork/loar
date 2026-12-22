/**
 * Hand a private Bubblegum tree's delegate role to the server's mint key.
 *
 * LOAR trees are `public: false`; `mint_v1` only accepts the tree creator or
 * delegate. The episode mint route signs with BUBBLEGUM_TREE_DELEGATE_KEYPAIR,
 * so that key must be the delegate (or the creator).
 *
 * Usage (signed by the current tree creator):
 *   TREE_CREATOR_KEYPAIR=~/.config/solana/id.json SOLANA_RPC_URL=… \
 *     pnpm tsx apps/server/scripts/solana/set-tree-delegate.ts <tree> <delegate-pubkey> [--execute]
 *
 * Dry-run by default: prints the current creator/delegate and the change.
 */
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Connection, PublicKey } from '@solana/web3.js';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { keypairIdentity, publicKey } from '@metaplex-foundation/umi';
import { mplBubblegum, setTreeDelegate } from '@metaplex-foundation/mpl-bubblegum';
import { readTreeAuthorities } from '../../src/lib/bubblegum-delegate';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(__dirname, '../../../../.env') });

async function main() {
  const [treeArg, delegateArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!treeArg || !delegateArg) {
    console.error('usage: set-tree-delegate.ts <tree> <delegate-pubkey> [--execute]');
    process.exit(1);
  }
  const rpcUrl = process.env.SOLANA_RPC_URL;
  if (!rpcUrl) throw new Error('SOLANA_RPC_URL is required');
  const tree = new PublicKey(treeArg);
  const delegate = new PublicKey(delegateArg);

  const auth = await readTreeAuthorities(new Connection(rpcUrl, 'confirmed'), tree);
  if (!auth) throw new Error(`no tree config for ${treeArg}`);
  console.log(`tree:     ${treeArg} (public=${auth.isPublic})`);
  console.log(`creator:  ${auth.creator.toBase58()}`);
  console.log(`delegate: ${auth.delegate.toBase58()} → ${delegate.toBase58()}`);
  if (auth.delegate.equals(delegate)) {
    console.log('already set ✓');
    return;
  }
  if (!process.argv.includes('--execute')) {
    console.log('\nDry-run only. Re-run with --execute (signed by the tree creator).');
    return;
  }

  const keypairPath = process.env.TREE_CREATOR_KEYPAIR;
  if (!keypairPath) throw new Error('TREE_CREATOR_KEYPAIR is required with --execute');
  const umi = createUmi(rpcUrl).use(mplBubblegum());
  const secret = Uint8Array.from(JSON.parse(readFileSync(keypairPath, 'utf-8')));
  const creator = umi.eddsa.createKeypairFromSecretKey(secret);
  if (creator.publicKey.toString() !== auth.creator.toBase58()) {
    throw new Error(`loaded keypair ${creator.publicKey} is not the tree creator`);
  }
  umi.use(keypairIdentity(creator));
  const res = await setTreeDelegate(umi, {
    merkleTree: publicKey(treeArg),
    newTreeDelegate: publicKey(delegateArg),
  }).sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
  console.log(`tx ${Buffer.from(res.signature).toString('base64')}`);
}

main().catch((err) => {
  console.error('set-tree-delegate failed:', err);
  process.exit(1);
});
