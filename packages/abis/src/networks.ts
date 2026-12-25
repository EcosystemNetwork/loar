/**
 * LOAR networks — the one list of chains a universe can be anchored on.
 *
 * A universe is OFF-CHAIN by default: it lives in Firestore with no contract,
 * token or gas. Anchoring it on a network is an optional, later step, and a
 * universe is anchored on at most one network. Everything that needs to know
 * "which chain is this universe on" goes through `resolveUniverseNetwork()`
 * instead of reading `chainId` / `chainNamespace` / `solanaCluster` directly,
 * because legacy docs encode that three different ways.
 *
 * Adding a chain = one entry here + its contract addresses in addresses.ts
 * (EVM) or solana-addresses.ts (Solana). Nothing else should hardcode chain
 * ids, RPCs or explorers.
 */
import type { ChainNamespace, ChainRef, SolanaCluster } from './chain';

export type NetworkKey =
  | 'ethereum'
  | 'sepolia'
  | 'robinhood'
  | 'robinhood-testnet'
  | 'solana'
  | 'solana-devnet';

/** Product-level family the creator picks ("Ethereum / Robinhood / Solana"). */
export type NetworkFamily = 'ethereum' | 'robinhood' | 'solana';

export interface LoarNetwork {
  key: NetworkKey;
  family: NetworkFamily;
  label: string;
  namespace: ChainNamespace;
  /** EVM only. */
  chainId?: number;
  /** Solana only. */
  cluster?: SolanaCluster;
  testnet: boolean;
  nativeSymbol: string;
  /** Public fallback RPC; deployments override via env (see rpcEnvVar). */
  defaultRpcUrl: string;
  /** Env var that overrides defaultRpcUrl on server and scripts. */
  rpcEnvVar: string;
  explorerUrl: string;
  /**
   * Whether new universes may be anchored here. False until the LOAR
   * contracts / program are deployed and verified on that network.
   */
  anchoringEnabled: boolean;
}

export const LOAR_NETWORKS: Record<NetworkKey, LoarNetwork> = {
  ethereum: {
    key: 'ethereum',
    family: 'ethereum',
    label: 'Ethereum',
    namespace: 'eip155',
    chainId: 1,
    testnet: false,
    nativeSymbol: 'ETH',
    defaultRpcUrl: 'https://ethereum-rpc.publicnode.com',
    rpcEnvVar: 'RPC_URL_ETHEREUM',
    explorerUrl: 'https://etherscan.io',
    anchoringEnabled: false,
  },
  sepolia: {
    key: 'sepolia',
    family: 'ethereum',
    label: 'Sepolia',
    namespace: 'eip155',
    chainId: 11155111,
    testnet: true,
    nativeSymbol: 'ETH',
    defaultRpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
    rpcEnvVar: 'RPC_URL_SEPOLIA',
    explorerUrl: 'https://sepolia.etherscan.io',
    anchoringEnabled: true,
  },
  robinhood: {
    key: 'robinhood',
    family: 'robinhood',
    label: 'Robinhood Chain',
    namespace: 'eip155',
    chainId: 4663,
    testnet: false,
    nativeSymbol: 'ETH',
    // Not verified: the public mainnet RPC did not answer eth_chainId (2026-12-24).
    defaultRpcUrl: 'https://rpc.chain.robinhood.com',
    rpcEnvVar: 'RPC_URL_ROBINHOOD',
    explorerUrl: 'https://explorer.chain.robinhood.com',
    anchoringEnabled: false,
  },
  'robinhood-testnet': {
    key: 'robinhood-testnet',
    family: 'robinhood',
    label: 'Robinhood Chain Testnet',
    namespace: 'eip155',
    // Verified: eth_chainId → 0xb626 on the RPC below (2026-12-24).
    chainId: 46630,
    testnet: true,
    nativeSymbol: 'ETH',
    defaultRpcUrl: 'https://rpc.testnet.chain.robinhood.com',
    rpcEnvVar: 'RPC_URL_ROBINHOOD_TESTNET',
    explorerUrl: 'https://explorer.testnet.chain.robinhood.com',
    // Flip on once UniverseManager is deployed there (addresses.ts).
    anchoringEnabled: false,
  },
  solana: {
    key: 'solana',
    family: 'solana',
    label: 'Solana',
    namespace: 'solana',
    cluster: 'mainnet-beta',
    testnet: false,
    nativeSymbol: 'SOL',
    defaultRpcUrl: 'https://api.mainnet-beta.solana.com',
    rpcEnvVar: 'SOLANA_RPC_URL_MAINNET',
    explorerUrl: 'https://explorer.solana.com',
    anchoringEnabled: false,
  },
  'solana-devnet': {
    key: 'solana-devnet',
    family: 'solana',
    label: 'Solana Devnet',
    namespace: 'solana',
    cluster: 'devnet',
    testnet: true,
    nativeSymbol: 'SOL',
    defaultRpcUrl: 'https://api.devnet.solana.com',
    rpcEnvVar: 'SOLANA_RPC_URL_DEVNET',
    explorerUrl: 'https://explorer.solana.com/?cluster=devnet',
    anchoringEnabled: false,
  },
};

export const NETWORK_KEYS = Object.keys(LOAR_NETWORKS) as NetworkKey[];

export function getNetwork(key: NetworkKey): LoarNetwork {
  return LOAR_NETWORKS[key];
}

export function isNetworkKey(v: unknown): v is NetworkKey {
  return typeof v === 'string' && v in LOAR_NETWORKS;
}

export function networkByChainId(chainId: number): LoarNetwork | null {
  return NETWORK_KEYS.map(getNetwork).find((n) => n.chainId === chainId) ?? null;
}

export function networkBySolanaCluster(cluster: SolanaCluster): LoarNetwork | null {
  return NETWORK_KEYS.map(getNetwork).find((n) => n.cluster === cluster) ?? null;
}

export function networkFromChainRef(ref: ChainRef): LoarNetwork | null {
  return ref.namespace === 'eip155'
    ? networkByChainId(ref.chainId)
    : networkBySolanaCluster(ref.cluster);
}

export function toChainRef(n: LoarNetwork): ChainRef {
  return n.namespace === 'eip155'
    ? { namespace: 'eip155', chainId: n.chainId! }
    : { namespace: 'solana', cluster: n.cluster! };
}

/** Networks new universes can be anchored on, optionally limited to testnets/mainnets. */
export function anchorableNetworks(opts: { testnet?: boolean } = {}): LoarNetwork[] {
  return NETWORK_KEYS.map(getNetwork).filter(
    (n) => n.anchoringEnabled && (opts.testnet === undefined || n.testnet === opts.testnet)
  );
}

export function explorerAddressUrl(n: LoarNetwork, address: string): string {
  if (n.namespace === 'solana') {
    const [base, q] = n.explorerUrl.split('?');
    return `${base.replace(/\/$/, '')}/address/${address}${q ? `?${q}` : ''}`;
  }
  return `${n.explorerUrl}/address/${address}`;
}

export function explorerTxUrl(n: LoarNetwork, tx: string): string {
  if (n.namespace === 'solana') {
    const [base, q] = n.explorerUrl.split('?');
    return `${base.replace(/\/$/, '')}/tx/${tx}${q ? `?${q}` : ''}`;
  }
  return `${n.explorerUrl}/tx/${tx}`;
}

// ─── Universe → network ─────────────────────────────────────────────────────

/** The chain fields a universe doc may carry, in any of its historical shapes. */
export interface UniverseChainFields {
  /** New field (multichain): 'offchain' or a NetworkKey. */
  network?: string | null;
  chainNamespace?: string | null;
  chainId?: number | null;
  solanaCluster?: string | null;
  mintTxHash?: string | null;
  address?: string | null;
}

export type UniverseAnchor =
  | { mode: 'offchain' }
  | { mode: 'onchain'; network: LoarNetwork }
  /** Has chain markers we can't map to a known network — treat as read-only. */
  | { mode: 'unknown'; reason: string };

const SEPOLIA_ID = 11155111;

/**
 * Normalize every historical universe shape to one answer:
 *   - `network` set                         → that (new docs)
 *   - chainNamespace 'offchain' / id fun_…  → off-chain
 *   - chainNamespace 'solana'               → solana by cluster (default devnet)
 *   - eip155 with chainId                   → network by chainId
 *   - eip155/no namespace, no chainId, 0x…  → Sepolia (pre-multichain default)
 *   - no markers at all                     → off-chain
 */
export function resolveUniverseNetwork(u: UniverseChainFields): UniverseAnchor {
  if (u.network) {
    if (u.network === 'offchain') return { mode: 'offchain' };
    if (isNetworkKey(u.network)) return { mode: 'onchain', network: getNetwork(u.network) };
    return { mode: 'unknown', reason: `unknown network "${u.network}"` };
  }
  const ns = u.chainNamespace ?? null;
  if (ns === 'offchain' || u.address?.startsWith('fun_')) return { mode: 'offchain' };
  if (ns === 'solana') {
    const cluster = (u.solanaCluster ?? 'devnet') as SolanaCluster;
    const n = networkBySolanaCluster(cluster);
    return n ? { mode: 'onchain', network: n } : { mode: 'unknown', reason: `cluster ${cluster}` };
  }
  if (typeof u.chainId === 'number') {
    const n = networkByChainId(u.chainId);
    return n ? { mode: 'onchain', network: n } : { mode: 'unknown', reason: `chain ${u.chainId}` };
  }
  if ((ns === 'eip155' || ns === null) && u.address && /^0x[0-9a-fA-F]{40}$/.test(u.address)) {
    // Legacy EVM rows were written without chainId and are all Sepolia — but
    // only when something says a contract exists; a bare 0x id with no mint
    // tx is an off-chain row that borrowed an address-shaped id.
    if (ns === 'eip155' || u.mintTxHash) {
      return { mode: 'onchain', network: getNetwork('sepolia') };
    }
  }
  return { mode: 'offchain' };
}

export const LEGACY_DEFAULT_CHAIN_ID = SEPOLIA_ID;
