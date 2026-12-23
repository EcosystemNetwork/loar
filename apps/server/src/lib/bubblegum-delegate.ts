/**
 * Server-held Bubblegum tree delegate.
 *
 * LOAR trees are created with `public: false`, so Bubblegum `mint_v1` only
 * accepts the tree creator or its delegate as `tree_creator_or_delegate`.
 * Passing the user's wallet there fails with TreeAuthorityIncorrect (6016).
 * The server keeps a dedicated delegate keypair (handed the role with
 * `scripts/solana/set-tree-delegate.ts`) and co-signs every cNFT mint.
 *
 * Env: BUBBLEGUM_TREE_DELEGATE_KEYPAIR — JSON byte array (solana-keygen
 * format) or base58-encoded 64-byte secret key.
 */
import { Keypair, PublicKey, type Connection } from '@solana/web3.js';
import bs58 from 'bs58';
import { BUBBLEGUM_PROGRAM_ID } from './bubblegum';

export class TreeDelegateError extends Error {
  readonly code = 'TREE_DELEGATE';
}

let cached: { raw: string; kp: Keypair } | null = null;

export function loadTreeDelegate(): Keypair {
  const raw = process.env.BUBBLEGUM_TREE_DELEGATE_KEYPAIR?.trim();
  if (!raw) {
    throw new TreeDelegateError(
      'BUBBLEGUM_TREE_DELEGATE_KEYPAIR is not set — the private Bubblegum tree only accepts its creator or delegate'
    );
  }
  if (cached?.raw === raw) return cached.kp;
  let secret: Uint8Array;
  try {
    secret = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
  } catch {
    throw new TreeDelegateError('BUBBLEGUM_TREE_DELEGATE_KEYPAIR is not a valid keypair');
  }
  if (secret.length !== 64) {
    throw new TreeDelegateError('BUBBLEGUM_TREE_DELEGATE_KEYPAIR must be a 64-byte secret key');
  }
  const kp = Keypair.fromSecretKey(secret);
  cached = { raw, kp };
  return kp;
}

/** TreeConfig PDA body: disc(8) tree_creator(32) tree_delegate(32) total(8) minted(8) public(1) */
export async function readTreeAuthorities(
  connection: Connection,
  merkleTree: PublicKey
): Promise<{ creator: PublicKey; delegate: PublicKey; isPublic: boolean } | null> {
  const [cfg] = PublicKey.findProgramAddressSync([merkleTree.toBuffer()], BUBBLEGUM_PROGRAM_ID);
  const acct = await connection.getAccountInfo(cfg, 'confirmed');
  if (!acct || acct.data.length < 89) return null;
  const d = acct.data;
  return {
    creator: new PublicKey(d.subarray(8, 40)),
    delegate: new PublicKey(d.subarray(40, 72)),
    isPublic: d[88] !== 0,
  };
}

/** Fail before broadcasting (and paying fees) when the key can't mint. */
export async function assertCanMint(
  connection: Connection,
  merkleTree: PublicKey,
  signer: PublicKey
): Promise<void> {
  const auth = await readTreeAuthorities(connection, merkleTree);
  if (!auth) throw new TreeDelegateError(`tree config for ${merkleTree.toBase58()} not found`);
  if (auth.isPublic) return;
  if (!auth.creator.equals(signer) && !auth.delegate.equals(signer)) {
    throw new TreeDelegateError(
      `tree ${merkleTree.toBase58()} is private; ${signer.toBase58()} is neither its creator (${auth.creator.toBase58()}) nor delegate (${auth.delegate.toBase58()}) — run scripts/solana/set-tree-delegate.ts`
    );
  }
}
