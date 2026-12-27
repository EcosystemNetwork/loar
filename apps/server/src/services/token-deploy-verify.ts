/**
 * Proof that a universe's token and governor came from the live UniverseManager.
 *
 * `universes.create` and `universes.finalizeTokenDeployment` used to store
 * whatever addresses the client sent, so a universe admin could point their
 * universe at any token, or replace the real one later.
 */
import { parseEventLogs } from 'viem';
import { UniverseManager } from '@loar/abis/addresses';
import { universeManagerAbi } from '@loar/abis/generated';
import { getChainClient } from '../lib/safe-admin';
import { getSuccessfulTx } from './tx-verify';

const DEFAULT_CHAIN_ID = 11155111;

const GET_TOKEN_ABI = [
  {
    name: 'getToken',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'address' }],
  },
] as const;

/**
 * Two checks, because `TokenCreated` does not name the universe:
 *   1. the tx has a UniverseManager `TokenCreated` for this token + governor;
 *   2. the universe contract itself reports this token (only the manager can
 *      set it, once), so another universe's real deployment is refused.
 */
export async function verifyTokenDeployment(params: {
  txHash: string | undefined;
  chainId: number | undefined;
  universeAddress: string;
  tokenAddress: string;
  governanceAddress: string;
}): Promise<{ hookAddress: string; lockerAddress: string }> {
  if (!params.txHash) throw new Error('Token deployment transaction hash is required');
  const chainId = params.chainId ?? DEFAULT_CHAIN_ID;
  const manager = (UniverseManager as Record<string, string>)[String(chainId)];
  if (!manager) throw new Error(`Chain ID ${chainId} is not supported.`);
  const token = params.tokenAddress.toLowerCase();
  const governor = params.governanceAddress.toLowerCase();

  const { receipt } = await getSuccessfulTx(params.txHash, chainId);
  const created = parseEventLogs({
    abi: universeManagerAbi,
    eventName: 'TokenCreated',
    logs: (receipt.logs ?? []).filter(
      (log: { address?: string }) => log.address?.toLowerCase() === manager.toLowerCase()
    ),
  }).find(
    ({ args }) =>
      args.tokenAddress.toLowerCase() === token && args.governor.toLowerCase() === governor
  );
  if (!created) throw new Error('Transaction did not deploy this token and governor');

  const onChainToken = await getChainClient(chainId).readContract({
    address: params.universeAddress as `0x${string}`,
    abi: GET_TOKEN_ABI,
    functionName: 'getToken',
  });
  if (onChainToken.toLowerCase() !== token) {
    throw new Error('This token was not deployed for this universe');
  }
  return {
    hookAddress: created.args.poolHook.toLowerCase(),
    lockerAddress: created.args.locker.toLowerCase(),
  };
}
