/**
 * StoryBounties on-chain escrow / settlement verification.
 *
 * `bounties.create` and `bounties.award` used to accept an optional,
 * unverified `txHash`. Any signed-in user could post a bounty with an
 * arbitrary reward, "award" it, and the router would mint canon, an
 * ACTIVE royalty-free content deal, a contentRegistrations revenue row and
 * an agent-commission ledger entry — none backed by real $LOAR.
 *
 * These helpers bind the off-chain record to the StoryBounties events:
 *   - `BountyCreated(bountyId, poster, universeId, reward, contentType)`
 *     proves the reward is escrowed by the caller's wallet.
 *   - `BountyClaimed(bountyId, winner, reward, platformFee)` proves the
 *     escrow was released to the winning submitter.
 * Each tx hash is claimed once through the cross-flow dedup authority in
 * tx-verify, so one escrow or payout can't back two bounties.
 */
import { parseEventLogs, type Hex } from 'viem';
import { storyBountiesAbi } from '@loar/abis/generated';
import * as addresses from '@loar/abis/addresses';
import { verifyAndClaimTx } from './tx-verify';
import { resolvePaymentChainId } from '../lib/payment-chains';

/** Upper bound on a bounty reward, in whole $LOAR. */
export const MAX_BOUNTY_REWARD_LOAR = 1_000_000;

const WEI_PER_LOAR = 10n ** 18n;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * StoryBounties address for the chain the receipt is read from. Env override
 * first (STORY_BOUNTIES_ADDRESS_<chainId>, then STORY_BOUNTIES_ADDRESS), then
 * the generated deployment map. Returns null when not deployed.
 */
export function storyBountiesAddress(chainId?: number): Hex | null {
  const resolved = resolvePaymentChainId(chainId);
  const fromEnv =
    process.env[`STORY_BOUNTIES_ADDRESS_${resolved}`] ?? process.env.STORY_BOUNTIES_ADDRESS;
  if (fromEnv && ADDRESS_RE.test(fromEnv)) return fromEnv.toLowerCase() as Hex;
  const map = (addresses as Record<string, Record<string, string> | undefined>).StoryBounties;
  const deployed = map?.[String(resolved)];
  return deployed && ADDRESS_RE.test(deployed) ? (deployed.toLowerCase() as Hex) : null;
}

function contractLogs(receipt: any, contract: string): any[] {
  return ((receipt?.logs ?? []) as Array<{ address?: string }>).filter(
    (l) => (l.address ?? '').toLowerCase() === contract
  );
}

const createdLogs = (receipt: any, contract: string) =>
  parseEventLogs({
    abi: storyBountiesAbi,
    logs: contractLogs(receipt, contract),
    eventName: 'BountyCreated',
    strict: true,
  });

const claimedLogs = (receipt: any, contract: string) =>
  parseEventLogs({
    abi: storyBountiesAbi,
    logs: contractLogs(receipt, contract),
    eventName: 'BountyClaimed',
    strict: true,
  });

export interface VerifiedEscrow {
  onChainBountyId: string;
  rewardWei: string;
  chainId: number;
  contract: string;
}

/**
 * On-chain universe ids an escrow may carry for this universe. The client sends
 * the universe address as a uint256, or the numeric mint id. 0 is platform-wide.
 * A universe with no numeric form (Solana, off-chain) can't back an escrow.
 */
export function escrowUniverseIds(
  universeId: string | undefined,
  mintedId?: string | number | null
): bigint[] {
  if (!universeId) return [0n];
  return [universeId, String(mintedId ?? '')]
    .filter((id) => ADDRESS_RE.test(id) || /^[1-9]\d*$/.test(id))
    .map((id) => BigInt(id));
}

/**
 * Verify a `createBounty` tx: emitted by StoryBounties, poster == caller
 * wallet, escrowed for this universe, reward >= the reward recorded off-chain.
 */
export async function verifyBountyEscrow(params: {
  txHash: string;
  chainId?: number;
  callerUid: string;
  posterAddress: string;
  rewardLoar: number;
  universeIds: bigint[];
}): Promise<VerifiedEscrow> {
  const chainId = resolvePaymentChainId(params.chainId);
  const contract = storyBountiesAddress(chainId);
  if (!contract) throw new Error(`StoryBounties is not deployed on chain ${chainId}.`);
  const minRewardWei = BigInt(Math.floor(params.rewardLoar)) * WEI_PER_LOAR;
  const poster = params.posterAddress.toLowerCase();

  let found: { onChainBountyId: bigint; reward: bigint } | null = null;
  await verifyAndClaimTx(params.txHash, 'bounty-escrow', params.callerUid, {
    chainId,
    expectedTo: contract,
    assertReceipt: (receipt) => {
      for (const log of createdLogs(receipt, contract)) {
        if (log.args.poster.toLowerCase() !== poster) continue;
        if (log.args.reward < minRewardWei) continue;
        if (!params.universeIds.includes(log.args.universeId)) continue;
        found = { onChainBountyId: log.args.bountyId, reward: log.args.reward };
        return;
      }
      throw new Error(
        'Transaction has no StoryBounties BountyCreated event escrowing this reward for this universe from your wallet.'
      );
    },
  });
  const escrow = found as { onChainBountyId: bigint; reward: bigint } | null;
  if (!escrow) throw new Error('Bounty escrow could not be verified.');
  return {
    onChainBountyId: escrow.onChainBountyId.toString(),
    rewardWei: escrow.reward.toString(),
    chainId,
    contract,
  };
}

export interface VerifiedSettlement {
  /** Gross reward released (winner payout + platform fee), in wei. */
  grossRewardWei: string;
}

/**
 * Verify an `awardBounty` tx released THIS bounty's escrow to THIS winner.
 */
export async function verifyBountySettlement(params: {
  txHash: string;
  chainId?: number;
  callerUid: string;
  bountyId: string;
  onChainBountyId: string;
  winnerAddress: string;
}): Promise<VerifiedSettlement> {
  const chainId = resolvePaymentChainId(params.chainId);
  const contract = storyBountiesAddress(chainId);
  if (!contract) throw new Error(`StoryBounties is not deployed on chain ${chainId}.`);
  const wantId = BigInt(params.onChainBountyId);
  const winner = params.winnerAddress.toLowerCase();

  let gross: bigint | null = null;
  await verifyAndClaimTx(params.txHash, `bounty-award:${params.bountyId}`, params.callerUid, {
    chainId,
    expectedTo: contract,
    assertReceipt: (receipt) => {
      for (const log of claimedLogs(receipt, contract)) {
        if (log.args.bountyId !== wantId) continue;
        if (log.args.winner.toLowerCase() !== winner) continue;
        gross = log.args.reward + log.args.platformFee;
        return;
      }
      throw new Error(
        'Transaction has no StoryBounties BountyClaimed event paying this bounty to the selected submitter.'
      );
    },
  });
  if (gross === null) throw new Error('Bounty settlement could not be verified.');
  return { grossRewardWei: (gross as bigint).toString() };
}
