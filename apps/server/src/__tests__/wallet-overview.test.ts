import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  tokens: vi.fn(),
  nfts: vi.fn(),
  swap: vi.fn(),
  solana: vi.fn(),
  solanaOn: vi.fn(),
  resolve: vi.fn(),
}));
vi.mock('../lib/circle-wallets', () => ({
  CIRCLE_ASSET_PAGE_SIZE: 50,
  getWalletTokens: m.tokens,
  getWalletNfts: m.nfts,
  listSwapWallets: m.swap,
}));
vi.mock('../lib/circle-solana', () => ({
  getOrCreateSolanaWallet: m.solana,
  isCircleSolanaConfigured: m.solanaOn,
}));
vi.mock('../lib/resolve-wallet', () => ({ resolveWalletByAddress: m.resolve }));

import { getWalletOverview } from '../services/wallet-overview';

const EVM = '0x1234567890abcdef1234567890abcdef12345678';
const SWAP = '0x00000000000000000000000000000000000000aa';
const SOL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const user = { uid: EVM, address: EVM };
const token = (symbol: string, isNative = false) => ({
  amount: '1.5',
  token: { symbol, name: symbol, isNative, tokenAddress: isNative ? '' : '0xabc' },
});

beforeEach(() => {
  vi.resetAllMocks();
  m.solanaOn.mockReturnValue(true);
  m.resolve.mockResolvedValue({ walletId: 'evm', address: EVM });
  m.solana.mockResolvedValue({ walletId: 'sol', address: SOL, blockchain: 'SOL-DEVNET' });
  m.swap.mockResolvedValue([]);
  m.tokens.mockResolvedValue([]);
  m.nfts.mockResolvedValue([]);
});

describe('getWalletOverview', () => {
  it('returns the EVM and Solana wallets with their own assets, native coin first', async () => {
    m.tokens.mockImplementation(async (id: string) =>
      id === 'evm' ? [token('LOAR'), token('ETH', true)] : [token('SOL', true)]
    );
    m.nfts.mockImplementation(async (id: string) =>
      id === 'evm' ? [{ amount: '1', nftTokenId: '7', token: { name: 'Episode' } }] : []
    );
    const { wallets } = await getWalletOverview(user);
    expect(wallets.map((w) => [w.role, w.network, w.address])).toEqual([
      ['primary', 'sepolia', EVM],
      ['solana', 'solana-devnet', SOL],
    ]);
    expect(wallets[0].tokens.items.map((t) => t.symbol)).toEqual(['ETH', 'LOAR']);
    expect(wallets[0].nfts?.items[0]).toMatchObject({ name: 'Episode', tokenId: '7' });
    expect(wallets[1].tokens.items[0].symbol).toBe('SOL');
  });

  it('reports a failed balance read as an error, not as an empty wallet', async () => {
    m.tokens.mockRejectedValue(new Error('circle down'));
    const { wallets } = await getWalletOverview(user);
    expect(wallets).toHaveLength(2);
    expect(wallets[0].tokens).toMatchObject({ items: [], error: true });
    expect(wallets[0].nfts?.error).toBe(false);
  });

  it('keeps the EVM wallet when Solana is unavailable', async () => {
    m.solana.mockRejectedValue(new Error('circle down'));
    const got = await getWalletOverview(user);
    expect(got.wallets.map((w) => w.role)).toEqual(['primary']);
    expect(got.solanaUnavailable).toBe(true);
  });

  it('lists swap wallets on their own network and skips the primary address', async () => {
    m.swap.mockResolvedValue([
      {
        walletId: 'evm',
        address: EVM.toUpperCase().replace('0X', '0x'),
        blockchain: 'ETH-SEPOLIA',
      },
      { walletId: 'swap', address: SWAP, blockchain: 'ETH' },
    ]);
    const { wallets } = await getWalletOverview(user);
    expect(wallets.filter((w) => w.role === 'swap')).toMatchObject([
      { network: 'ethereum', address: SWAP },
    ]);
  });
});
