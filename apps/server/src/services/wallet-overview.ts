/**
 * Every wallet on a LOAR account, with its tokens and NFTs — backs
 * /settings/wallets. Each wallet and each asset list fails on its own, so one
 * provider outage never hides the rest or reads as an empty wallet.
 */
import { createPublicClient, formatEther, http } from 'viem';
import { sepolia } from 'viem/chains';
import {
  CIRCLE_ASSET_PAGE_SIZE,
  getWalletNfts,
  getWalletTokens,
  listSwapWallets,
} from '../lib/circle-wallets';
import { getOrCreateSolanaWallet, isCircleSolanaConfigured } from '../lib/circle-solana';
import { resolveWalletByAddress } from '../lib/resolve-wallet';
import { isEvmAddress, readOnchainBalances } from './onchain-balances';

export type WalletNetwork = 'ethereum' | 'sepolia' | 'solana' | 'solana-devnet';

export interface WalletToken {
  /** Contract / mint address, null for the native coin. */
  address: string | null;
  name: string;
  symbol: string;
  amount: string;
  isNative: boolean;
}

export interface WalletNft {
  contract: string | null;
  tokenId: string | null;
  name: string;
  amount: string;
}

/** `error` means the list could not be read, which is not the same as empty. */
export interface AssetList<T> {
  items: T[];
  error: boolean;
  /** More assets exist than are listed. */
  truncated: boolean;
}

export interface WalletOverviewEntry {
  role: 'primary' | 'solana' | 'swap';
  network: WalletNetwork;
  address: string;
  /** False for an external wallet the user signed in with. */
  managed: boolean;
  tokens: AssetList<WalletToken>;
  /** Null when NFTs can't be listed for this wallet. */
  nfts: AssetList<WalletNft> | null;
}

export interface WalletOverview {
  wallets: WalletOverviewEntry[];
  /** Solana is enabled but the wallet could not be loaded. */
  solanaUnavailable: boolean;
  /** Swap wallets could not be looked up. */
  swapUnavailable: boolean;
}

async function readList<R, T>(
  label: string,
  read: () => Promise<R[]>,
  map: (row: R) => T
): Promise<AssetList<T>> {
  try {
    const rows = await read();
    return {
      items: rows.map(map),
      error: false,
      truncated: rows.length >= CIRCLE_ASSET_PAGE_SIZE,
    };
  } catch (err) {
    console.error(`[wallet-overview] ${label} failed:`, (err as Error).message);
    return { items: [], error: true, truncated: false };
  }
}

async function circleEntry(
  role: WalletOverviewEntry['role'],
  network: WalletNetwork,
  wallet: { walletId: string; address: string }
): Promise<WalletOverviewEntry> {
  const [tokens, nfts] = await Promise.all([
    readList(
      `${network} tokens`,
      () => getWalletTokens(wallet.walletId),
      ({ amount, token }): WalletToken => ({
        address: token.tokenAddress || null,
        name: token.name || token.symbol || 'Unknown token',
        symbol: token.symbol || '',
        amount,
        isNative: token.isNative,
      })
    ),
    readList(
      `${network} NFTs`,
      () => getWalletNfts(wallet.walletId),
      ({ amount, nftTokenId, token }): WalletNft => ({
        contract: token.tokenAddress || null,
        tokenId: nftTokenId || null,
        name: token.name || token.symbol || 'Unnamed NFT',
        amount,
      })
    ),
  ]);
  tokens.items.sort((a, b) => Number(b.isNative) - Number(a.isNative));
  return { role, network, address: wallet.address, managed: true, tokens, nfts };
}

/** External wallets have no Circle id, so read ETH and $LOAR from the chain. */
async function externalEntry(address: `0x${string}`): Promise<WalletOverviewEntry> {
  const tokens = await readList(
    'external wallet',
    async (): Promise<WalletToken[]> => {
      const client = createPublicClient({
        chain: sepolia,
        transport: http(process.env.RPC_URL ?? process.env.PONDER_RPC_URL_2 ?? ''),
      });
      const [wei, chain] = await Promise.all([
        client.getBalance({ address }),
        readOnchainBalances(client, address),
      ]);
      return [
        { address: null, name: 'Ether', symbol: 'ETH', amount: formatEther(wei), isNative: true },
        {
          address: null,
          name: 'LOAR',
          symbol: 'LOAR',
          amount: chain.loarBalance,
          isNative: false,
        },
      ];
    },
    (t) => t
  );
  return { role: 'primary', network: 'sepolia', address, managed: false, tokens, nfts: null };
}

export async function getWalletOverview(user: {
  uid: string;
  address?: string | null;
}): Promise<WalletOverview> {
  const { uid, address } = user;

  const primary = async (): Promise<WalletOverviewEntry[]> => {
    if (!isEvmAddress(address)) return [];
    const wallet = await resolveWalletByAddress(address);
    return [
      wallet ? await circleEntry('primary', 'sepolia', wallet) : await externalEntry(address),
    ];
  };

  const solana = async (): Promise<WalletOverviewEntry[]> => {
    if (!isCircleSolanaConfigured()) return [];
    const wallet = await getOrCreateSolanaWallet(uid);
    const network = wallet.blockchain === 'SOL' ? 'solana' : 'solana-devnet';
    return [await circleEntry('solana', network, wallet)];
  };

  const swap = async (): Promise<WalletOverviewEntry[]> => {
    const wallets = await listSwapWallets(uid);
    return Promise.all(
      wallets
        .filter((w) => w.address.toLowerCase() !== address?.toLowerCase())
        .map((w) => circleEntry('swap', w.blockchain === 'ETH' ? 'ethereum' : 'sepolia', w))
    );
  };

  const [primaryResult, solanaResult, swapResult] = await Promise.allSettled([
    primary(),
    solana(),
    swap(),
  ]);
  // Without the sign-in wallet the page has nothing truthful to show.
  if (primaryResult.status === 'rejected') throw primaryResult.reason;
  for (const r of [solanaResult, swapResult]) {
    if (r.status === 'rejected') console.error('[wallet-overview] wallet lookup failed:', r.reason);
  }

  return {
    wallets: [
      ...primaryResult.value,
      ...(solanaResult.status === 'fulfilled' ? solanaResult.value : []),
      ...(swapResult.status === 'fulfilled' ? swapResult.value : []),
    ],
    solanaUnavailable: solanaResult.status === 'rejected',
    swapUnavailable: swapResult.status === 'rejected',
  };
}
