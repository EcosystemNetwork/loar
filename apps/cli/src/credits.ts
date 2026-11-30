/**
 * Headless credit purchase: the agent pays ETH from its OWN wallet to the
 * LOAR treasury, waits for finality, then redeems the tx hash through the
 * existing credits.purchaseWithFiat (paymentMethod 'eth') flow. The server
 * checks: sender == this account, recipient == treasury, amount ≥ package
 * price, ≥ 6 confirmations, and that the hash was never used before.
 */
import { createPublicClient, createWalletClient, formatEther, http, type Chain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { mainnet, sepolia } from 'viem/chains';
import type { LoarClient } from '@loar/mcp-server';
import type { LoarConfig } from './config.js';

export const CHAINS: Record<string, { chain: Chain; rpc: string }> = {
  sepolia: { chain: sepolia, rpc: 'https://ethereum-sepolia-rpc.publicnode.com' },
  mainnet: { chain: mainnet, rpc: 'https://ethereum-rpc.publicnode.com' },
};

/** Must match MIN_CONFIRMATIONS in the server's credits router (6), plus one. */
const CONFIRMATIONS = 7;
/** Price can move between send and verify (live ETH/USD); overpay slightly. */
const PRICE_BUFFER_BPS = 200n;

export interface CreditPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  fiatPriceUsd: number;
  ethPriceWei: string;
}

export async function listPackages(client: LoarClient): Promise<CreditPackage[]> {
  return client.query<CreditPackage[]>('credits.getPackages');
}

export async function getBalance(client: LoarClient): Promise<unknown> {
  return client.query('credits.getBalance');
}

async function treasuryAddress(serverUrl: string): Promise<`0x${string}`> {
  const res = await fetch(`${serverUrl}/api/agents/manifest`);
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  const m = (await res.json()) as { credits?: { treasuryAddress?: string | null } };
  const t = m.credits?.treasuryAddress;
  if (!t || !/^0x[0-9a-fA-F]{40}$/.test(t)) {
    throw new Error('Server has no TREASURY_ADDRESS configured; ETH credit purchases are off.');
  }
  return t as `0x${string}`;
}

export async function buyCredits(
  cfg: LoarConfig,
  client: LoarClient,
  opts: { packageId: string; chain?: string; log?: (l: string) => void }
): Promise<unknown> {
  const log = opts.log ?? ((l: string) => process.stderr.write(l + '\n'));
  if (!cfg.privateKey) throw new Error('Buying credits pays from the agent wallet; no key found.');
  const net = CHAINS[opts.chain ?? 'sepolia'];
  if (!net) throw new Error(`--chain must be one of ${Object.keys(CHAINS).join(', ')}`);

  const pkg = (await listPackages(client)).find((p) => p.id === opts.packageId);
  if (!pkg) throw new Error(`Unknown package "${opts.packageId}". Run \`loar credits\`.`);
  const price = BigInt(pkg.ethPriceWei || '0');
  if (price === 0n) throw new Error('ETH pricing is not configured on the server.');
  const value = price + (price * PRICE_BUFFER_BPS) / 10_000n;

  const to = await treasuryAddress(cfg.serverUrl);
  const account = privateKeyToAccount(cfg.privateKey);
  const pub = createPublicClient({ chain: net.chain, transport: http(net.rpc) });
  const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });

  const bal = await pub.getBalance({ address: account.address });
  if (bal < value) {
    throw new Error(
      `Agent wallet ${account.address} has ${formatEther(bal)} ETH on ${net.chain.name}; ` +
        `package "${pkg.id}" needs ~${formatEther(value)} ETH plus gas.`
    );
  }

  log(
    `sending ${formatEther(value)} ETH on ${net.chain.name} to ${to} for ${pkg.name} (${pkg.credits + pkg.bonusCredits} credits)…`
  );
  const hash = await wallet.sendTransaction({ to, value });
  log(`tx ${hash}; waiting for ${CONFIRMATIONS} confirmations…`);
  const receipt = await pub.waitForTransactionReceipt({
    hash,
    confirmations: CONFIRMATIONS,
    timeout: 15 * 60_000,
  });
  if (receipt.status !== 'success') throw new Error(`payment tx ${hash} reverted`);

  // Redeem. Safe to retry with the same hash: the server is idempotent per
  // (user, paymentRef), so a timeout here never double-charges.
  const result = await client.mutate('credits.purchaseWithFiat', {
    packageId: pkg.id,
    paymentMethod: 'eth',
    paymentRef: hash,
    amountPaid: value.toString(),
    chainId: net.chain.id,
  });
  return { txHash: hash, chainId: net.chain.id, ...((result as object) ?? {}) };
}

/** Redeem an already-sent payment (e.g. after a timeout). */
export async function redeemCredits(
  client: LoarClient,
  opts: { packageId: string; txHash: string; chain?: string }
): Promise<unknown> {
  const net = CHAINS[opts.chain ?? 'sepolia'];
  if (!net) throw new Error(`--chain must be one of ${Object.keys(CHAINS).join(', ')}`);
  return client.mutate('credits.purchaseWithFiat', {
    packageId: opts.packageId,
    paymentMethod: 'eth',
    paymentRef: opts.txHash,
    chainId: net.chain.id,
  });
}
