/**
 * Find UniverseManager mints that landed on-chain but never got a Firestore
 * row — the CONFIRMED-state bug returned HTTP 500 after the contract existed,
 * so /studio stayed empty and a retry deployed another copy.
 *
 * Recovery reads UniverseCreated logs for the signed-in wallet, pulls name /
 * image / description off the universe contract, and writes the same document
 * `universes.create` would have written.
 */
import { decodeEventLog, getAddress, parseAbi, parseAbiItem, type Hash } from 'viem';
import { UniverseManager } from '@loar/abis/addresses';
import { getChainClient } from '../../lib/safe-admin';
import { db } from '../../lib/firebase';
import { getSuccessfulTx } from '../../services/tx-verify';
import { createUniverse } from './universes.handlers';

const UNIVERSE_CREATED = parseAbiItem('event UniverseCreated(address universe, address creator)');
const LP_SEED = parseAbiItem(
  'event UniverseLpSeed(uint256 indexed universeId, address indexed creator, uint256 amount)'
);
const META_ABI = parseAbi([
  'function universeName() view returns (string)',
  'function universeImageUrl() view returns (string)',
  'function universeDescription() view returns (string)',
  'function associatedToken() view returns (address)',
]);

const ZERO = '0x0000000000000000000000000000000000000000';
const DEFAULT_COVER = 'https://loar.fun/default-universe-cover.svg';
const LOG_STEP = 2_000n;

/** Stable prefix so the create page can refuse to mint when the scan is partial. */
export const INCOMPLETE_MINT_SCAN = 'INCOMPLETE_MINT_SCAN';

export function incompleteScanError(ranges: string[]): Error {
  return new Error(
    `${INCOMPLETE_MINT_SCAN}: Could not scan Sepolia logs (${ranges.join(', ')}). Refusing to deploy another universe until the scan succeeds.`
  );
}

/**
 * Fetch every range. A single RPC failure throws instead of returning the
 * ranges that happened to succeed — a missing chunk can hide the unsaved
 * mint the caller is about to duplicate.
 */
export async function scanRanges<T>(
  ranges: Array<{ from: bigint; to: bigint }>,
  fetchRange: (range: { from: bigint; to: bigint }) => Promise<T[]>
): Promise<T[]> {
  const found: T[] = [];
  const failed: string[] = [];
  for (const range of ranges) {
    try {
      found.push(...(await fetchRange(range)));
    } catch {
      failed.push(`${range.from}-${range.to}`);
    }
  }
  if (failed.length > 0) throw incompleteScanError(failed);
  return found;
}

export interface CreatedMint {
  universe: `0x${string}`;
  creator: `0x${string}`;
  txHash: `0x${string}`;
  blockNumber: bigint;
}

export function chunkBlockRange(
  from: bigint,
  to: bigint,
  step = LOG_STEP
): Array<{ from: bigint; to: bigint }> {
  if (from > to) return [];
  const out: Array<{ from: bigint; to: bigint }> = [];
  for (let start = from; start <= to; start += step) {
    const end = start + step - 1n > to ? to : start + step - 1n;
    out.push({ from: start, to: end });
  }
  return out;
}

/** Newest mint per universe address, excluding docs we already have. */
export function selectUnregisteredMints(
  logs: CreatedMint[],
  caller: string,
  existingIds: Set<string>
): CreatedMint[] {
  const callerL = caller.toLowerCase();
  const best = new Map<string, CreatedMint>();
  for (const log of logs) {
    if (log.creator.toLowerCase() !== callerL) continue;
    const id = log.universe.toLowerCase();
    if (existingIds.has(id)) continue;
    const prev = best.get(id);
    if (!prev || log.blockNumber >= prev.blockNumber) best.set(id, log);
  }
  return [...best.values()].sort((a, b) => (a.blockNumber < b.blockNumber ? -1 : 1));
}

function httpUrlOrDefault(value: string | undefined): string {
  if (value && /^https?:\/\//i.test(value)) return value;
  return DEFAULT_COVER;
}

async function alreadyRegistered(ids: string[]): Promise<Set<string>> {
  const existing = new Set<string>();
  await Promise.all(
    ids.map(async (id) => {
      const snap = await db.collection('cinematicUniverses').doc(id.toLowerCase()).get();
      if (snap.exists) existing.add(id.toLowerCase());
    })
  );
  return existing;
}

async function universeIdFromReceipt(txHash: Hash, chainId: number): Promise<string | undefined> {
  try {
    const { receipt } = await getSuccessfulTx(txHash, chainId);
    for (const log of receipt.logs ?? []) {
      try {
        const decoded = decodeEventLog({
          abi: [LP_SEED],
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'UniverseLpSeed' && decoded.args.universeId != null) {
          return decoded.args.universeId.toString();
        }
      } catch {
        // not this event
      }
    }
  } catch {
    // Registration still works without the numeric id; the editor falls back
    // to off-chain mode until something backfills onChainUniverseId.
  }
  return undefined;
}

async function importOne(
  mint: CreatedMint,
  caller: string,
  chainId: number
): Promise<{ id: string; name: string | null; address: string; txHash: string }> {
  const client = getChainClient(chainId);
  const address = getAddress(mint.universe);
  let name = '';
  let image = '';
  let description = '';
  let token = ZERO;
  try {
    const [n, img, desc, associated] = await Promise.all([
      client.readContract({ address, abi: META_ABI, functionName: 'universeName' }),
      client.readContract({ address, abi: META_ABI, functionName: 'universeImageUrl' }),
      client.readContract({ address, abi: META_ABI, functionName: 'universeDescription' }),
      client.readContract({ address, abi: META_ABI, functionName: 'associatedToken' }),
    ]);
    name = n;
    image = img;
    description = desc;
    token = associated;
  } catch (err) {
    console.error(`[recover] metadata read failed for ${address}:`, err);
  }
  const hasToken = token.toLowerCase() !== ZERO;
  const onChainUniverseId = await universeIdFromReceipt(mint.txHash, chainId);
  const result = await createUniverse({
    address,
    creator: caller,
    name: name || 'Recovered universe',
    tokenAddress: hasToken ? token : ZERO,
    governanceAddress: ZERO,
    imageUrl: httpUrlOrDefault(image),
    description: description || 'Recovered from Sepolia after the deploy confirmed.',
    onChainUniverseId,
    mintTxHash: mint.txHash,
    chainId,
    universeType: hasToken ? 'monetized' : 'fun',
    isPrivate: !hasToken,
  });
  return {
    id: result.data.id,
    name: result.data.name ?? null,
    address,
    txHash: mint.txHash,
  };
}

async function mintsFromTxHash(
  txHash: Hash,
  chainId: number,
  caller: string
): Promise<CreatedMint[]> {
  const manager = (UniverseManager as Record<string, string>)[String(chainId)];
  if (!manager) throw new Error(`Chain ID ${chainId} is not supported.`);
  const { receipt } = await getSuccessfulTx(txHash, chainId);
  const out: CreatedMint[] = [];
  for (const log of receipt.logs ?? []) {
    if ((log.address ?? '').toLowerCase() !== manager.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({
        abi: [UNIVERSE_CREATED],
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName !== 'UniverseCreated') continue;
      if (decoded.args.creator.toLowerCase() !== caller.toLowerCase()) continue;
      out.push({
        universe: getAddress(decoded.args.universe),
        creator: getAddress(decoded.args.creator),
        txHash,
        blockNumber: BigInt(receipt.blockNumber ?? 0),
      });
    } catch {
      // not UniverseCreated
    }
  }
  return out;
}

async function scanRecentMints(chainId: number): Promise<CreatedMint[]> {
  const manager = (UniverseManager as Record<string, string>)[String(chainId)];
  if (!manager) throw new Error(`Chain ID ${chainId} is not supported.`);
  const client = getChainClient(chainId);
  const latest = await client.getBlockNumber();
  const lookback = BigInt(process.env.UNIVERSE_RECOVER_LOOKBACK_BLOCKS ?? '8000');
  const from = latest > lookback ? latest - lookback : 0n;
  const address = getAddress(manager);
  return scanRanges(chunkBlockRange(from, latest), async (range) => {
    const logs = await client.getLogs({
      address,
      event: UNIVERSE_CREATED,
      fromBlock: range.from,
      toBlock: range.to,
    });
    const found: CreatedMint[] = [];
    for (const log of logs) {
      if (!log.args.universe || !log.args.creator || !log.transactionHash) continue;
      found.push({
        universe: getAddress(log.args.universe),
        creator: getAddress(log.args.creator),
        txHash: log.transactionHash,
        blockNumber: log.blockNumber ?? 0n,
      });
    }
    return found;
  });
}

export async function recoverUnregisteredUniverses(opts: {
  caller: string;
  chainId: number;
  txHash?: Hash;
  /** Import at most this many (the caller's free universe slots). */
  max?: number;
}): Promise<{
  imported: Array<{ id: string; name: string | null; address: string; txHash: string }>;
  skipped: number;
}> {
  const caller = getAddress(opts.caller);
  const discovered = opts.txHash
    ? await mintsFromTxHash(opts.txHash, opts.chainId, caller)
    : await scanRecentMints(opts.chainId);
  const existing = await alreadyRegistered(discovered.map((m) => m.universe));
  const todo = selectUnregisteredMints(discovered, caller, existing).slice(
    0,
    Math.min(20, opts.max ?? 20)
  );
  const imported = [];
  for (const mint of todo) {
    try {
      imported.push(await importOne(mint, caller, opts.chainId));
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (message.includes('already exists')) continue;
      console.error(`[recover] import failed for ${mint.universe}:`, err);
    }
  }
  return { imported, skipped: discovered.length - todo.length };
}
