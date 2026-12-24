/**
 * Mint fee proof for the universe credit pool.
 *
 * Credits can be moved to a personal balance, so they are only granted when a
 * mainnet mint receipt shows a fee was paid. Testnet, Solana and off-chain
 * universes cost nothing to create and earn no credits.
 */
import { decodeEventLog, parseAbi } from 'viem';
import { mainnet } from 'viem/chains';
import { UniverseManager } from '@loar/abis/addresses';
import { getSuccessfulTx } from '../../services/tx-verify';

const MINT_EVENTS = parseAbi([
  'event UniverseCreated(address universe, address creator)',
  'event UniverseLpSeed(uint256 indexed universeId, address indexed creator, uint256 amount)',
]);

export interface MintFeeQuery {
  address: string;
  chainNamespace?: 'eip155' | 'solana';
  chainId?: number;
  mintTxHash?: string;
}

/** Wei paid to mint this universe on mainnet, or 0n when no fee is provable. */
export async function paidMintFeeWei(
  query: MintFeeQuery,
  managers: Record<string, string> = UniverseManager
): Promise<bigint> {
  if ((query.chainNamespace ?? 'eip155') !== 'eip155') return 0n;
  if (query.chainId !== mainnet.id || !query.mintTxHash) return 0n;
  const manager = managers[String(mainnet.id)]?.toLowerCase();
  if (!manager) return 0n;

  const { receipt } = await getSuccessfulTx(query.mintTxHash, mainnet.id);
  let created = 0;
  let matches = false;
  let fee = 0n;
  for (const log of receipt.logs ?? []) {
    if ((log.address ?? '').toLowerCase() !== manager) continue;
    try {
      const event = decodeEventLog({ abi: MINT_EVENTS, data: log.data, topics: log.topics });
      if (event.eventName === 'UniverseCreated') {
        created++;
        matches ||= event.args.universe.toLowerCase() === query.address.toLowerCase();
      } else {
        fee += event.args.amount;
      }
    } catch {
      // another manager event
    }
  }
  // A batched mint reports several fees; credit only an unambiguous one.
  return matches && created === 1 ? fee : 0n;
}
