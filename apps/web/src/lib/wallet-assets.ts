/** Display helpers for /settings/wallets. */
import { getExplorerAddressUrl, getSolanaExplorerAddressUrl } from '@/configs/chains';

export type WalletNetwork = 'ethereum' | 'sepolia' | 'solana' | 'solana-devnet';

export const NETWORKS: Record<WalletNetwork, { label: string; testnet: boolean }> = {
  ethereum: { label: 'Ethereum', testnet: false },
  sepolia: { label: 'Sepolia testnet', testnet: true },
  solana: { label: 'Solana', testnet: false },
  'solana-devnet': { label: 'Solana devnet', testnet: true },
};

export function explorerUrl(network: WalletNetwork, address: string): string {
  if (network === 'solana') return getSolanaExplorerAddressUrl('mainnet-beta', address);
  if (network === 'solana-devnet') return getSolanaExplorerAddressUrl('devnet', address);
  return getExplorerAddressUrl(network === 'ethereum' ? 1 : 11155111, address);
}

/** Decimal string to at most 6 places. A non-zero balance never displays as 0. */
export function formatAmount(amount: string): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) return amount;
  const whole = BigInt(match[1]).toLocaleString('en-US');
  const frac = (match[2] ?? '').slice(0, 6).replace(/0+$/, '');
  if (frac) return `${whole}.${frac}`;
  return BigInt(match[1]) === 0n && !isZero(amount) ? '<0.000001' : whole;
}

export function isZero(amount: string): boolean {
  return /^0*(?:\.0*)?$/.test(amount);
}
