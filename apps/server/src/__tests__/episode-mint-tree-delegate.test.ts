import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';

const user = Keypair.generate().publicKey;
const delegate = Keypair.generate();
const stranger = Keypair.generate().publicKey;

let treeDelegateOnChain = delegate.publicKey;
const executed: any[] = [];
const mintArgs: any[] = [];

function treeConfig(creator: PublicKey, del: PublicKey, isPublic = false) {
  const d = Buffer.alloc(96);
  creator.toBuffer().copy(d, 8);
  del.toBuffer().copy(d, 40);
  d[88] = isPublic ? 1 : 0;
  return d;
}

vi.mock('../lib/circle-solana', () => ({
  activeCluster: () => 'devnet',
  getOrCreateSolanaWallet: vi.fn(async () => ({ address: user.toBase58(), walletId: 'w1' })),
  getSolanaConnection: () => ({
    getAccountInfo: vi.fn(async () => ({
      data: treeConfig(stranger, treeDelegateOnChain),
    })),
  }),
  executeSolanaTransaction: vi.fn(async (req: any) => {
    executed.push(req);
    return { txId: 'sig', signature: 'sig', state: 'COMPLETE' };
  }),
}));
vi.mock('../lib/bubblegum', async (orig) => {
  const actual = (await orig()) as any;
  return {
    ...actual,
    buildMintCnftIx: vi.fn((args: any) => {
      mintArgs.push(args);
      return { keys: [], programId: actual.BUBBLEGUM_PROGRAM_ID, data: Buffer.alloc(0) };
    }),
  };
});
vi.mock('../lib/firebase', () => ({ db: {}, firebaseAvailable: false }));

describe('mintEpisodeCnft — private tree', () => {
  beforeEach(() => {
    executed.length = 0;
    mintArgs.length = 0;
    treeDelegateOnChain = delegate.publicKey;
    process.env.BUBBLEGUM_TREE_DELEGATE_KEYPAIR = JSON.stringify(Array.from(delegate.secretKey));
  });

  const req = () => ({
    userId: 'u1',
    universeAddress: Keypair.generate().publicKey.toBase58(),
    contentHash: Buffer.alloc(32, 7),
    metadataUri: 'https://example.com/m.json',
    title: 'Ep 1',
  });

  it('mints with the server tree delegate, not the user wallet, and co-signs', async () => {
    const { mintEpisodeCnft } = await import('../services/solana/episode-mint');
    await mintEpisodeCnft(req());
    expect(mintArgs[0].treeCreatorOrDelegate.toBase58()).toBe(delegate.publicKey.toBase58());
    expect(mintArgs[0].leafOwner.toBase58()).toBe(user.toBase58());
    expect(executed[0].additionalSigners[0].publicKey.toBase58()).toBe(
      delegate.publicKey.toBase58()
    );
  });

  it('refuses before broadcasting when the key is not the tree delegate', async () => {
    treeDelegateOnChain = stranger;
    const { mintEpisodeCnft } = await import('../services/solana/episode-mint');
    await expect(mintEpisodeCnft(req())).rejects.toThrow(/neither its creator/);
    expect(executed).toHaveLength(0);
  });

  it('refuses when no delegate key is configured', async () => {
    delete process.env.BUBBLEGUM_TREE_DELEGATE_KEYPAIR;
    const { mintEpisodeCnft } = await import('../services/solana/episode-mint');
    await expect(mintEpisodeCnft(req())).rejects.toThrow(/BUBBLEGUM_TREE_DELEGATE_KEYPAIR/);
    expect(executed).toHaveLength(0);
  });
});
