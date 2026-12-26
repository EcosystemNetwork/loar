/**
 * Alerts when a deployed LOAR contract changes owner.
 *
 *   pnpm check:owners
 *
 * Reads owner() on every contract in deployments/sepolia.json, plus the NFT
 * beacons (their owner can upgrade every NFT collection), and compares it with
 * the owner recorded below. Read-only: no keys, no dependencies.
 *
 * On Sepolia the expected owner is the deployer wallet, because ownership has
 * not been handed to a Safe + Timelock (docs/governance-transition.md). After a
 * handover, change EXPECTED_OWNER in the same PR that records it.
 *
 * SEPOLIA_RPC_URL is optional; public endpoints are the fallback.
 *
 * Exit codes: 0 = as expected, 1 = an owner is not what we recorded,
 * 2 = could not check (RPC down, wrong chain, bad deployments file).
 */
import { readFileSync } from 'node:fs';

const EXPECTED_OWNER = '0x116C28e6DCABCa363f83217C712d79DCE168d90e';

/** Contracts whose recorded owner is not EXPECTED_OWNER. */
const EXCEPTIONS = {
  // Deployed through the CREATE2 proxy, which became the owner and can never
  // act as one. Harmless: the hook has no owner-only functions.
  LoarHookStaticFee: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
};

/** Contracts with no owner(). Any other contract that stops answering is flagged. */
const NO_OWNER = new Set([
  'UniverseTokenDeployer',
  'Universe',
  'UniverseMetadataRenderer',
  // NFT implementations: the beacons below control them.
  'EpisodeEditionCollection',
  'CharacterNFT',
  'EntityNFT',
  'EntityEditionNFT',
  'EpisodeNFT',
]);

/** RevenueModuleFactory getters that return each beacon's address. */
const BEACONS = {
  EpisodeEditionBeacon: '0xd3f2a19b', // episodeBeacon()
  CharacterNFTBeacon: '0x99a3bb34', // characterBeacon()
  EntityNFTBeacon: '0x7cd72d83', // entityBeacon()
  EntityEditionBeacon: '0xeb69fb42', // entityEdBeacon()
  EpisodeNFTBeacon: '0xe6c1318a', // episodeNftBeacon()
};
const OWNER = '0x8da5cb5b'; // owner()

const RPCS = [
  process.env.SEPOLIA_RPC_URL,
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
  'https://sepolia.drpc.org',
].filter(Boolean);

async function rpc(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Calls a getter that returns an address. Null when the contract has none. */
async function readAddress(url, to, data) {
  const { result, error } = await rpc(url, 'eth_call', [{ to, data }, 'latest']);
  if (error) {
    if (error.code === 3 || /revert/i.test(error.message ?? '')) return null;
    throw new Error(error.message ?? 'RPC error');
  }
  if (typeof result !== 'string') throw new Error('RPC returned no result');
  return /^0x0{24}[0-9a-f]{40}$/i.test(result) ? `0x${result.slice(26)}` : null;
}

async function check(url, deployment) {
  const { result: chain } = await rpc(url, 'eth_chainId', []);
  if (Number(chain) !== deployment.chainId) throw new Error(`wrong chain: ${chain}`);

  const targets = { ...deployment.contracts };
  const factory = targets.RevenueModuleFactory;
  if (!factory) throw new Error('RevenueModuleFactory is missing from deployments/sepolia.json');
  for (const [name, getter] of Object.entries(BEACONS)) {
    targets[name] = await readAddress(url, factory, getter);
  }

  const rows = [];
  for (const [name, address] of Object.entries(targets)) {
    if (NO_OWNER.has(name)) continue;
    const actual = address && (await readAddress(url, address, OWNER));
    const expected = EXCEPTIONS[name] ?? EXPECTED_OWNER;
    const ok = actual?.toLowerCase() === expected.toLowerCase();
    rows.push({ name, address, actual, expected, ok });
  }
  return rows;
}

async function main() {
  const file = new URL('../deployments/sepolia.json', import.meta.url);
  const deployment = JSON.parse(readFileSync(file, 'utf8'));

  let rows;
  for (const [i, url] of RPCS.entries()) {
    try {
      rows = await check(url, deployment);
      break;
    } catch (err) {
      // By number: a configured URL can contain an API key, and so can the error.
      const custom = url === process.env.SEPOLIA_RPC_URL;
      console.error(`RPC ${i + 1} of ${RPCS.length} failed${custom ? '' : `: ${err.message}`}`);
    }
  }
  if (!rows) throw new Error('No Sepolia RPC could complete the check');

  const bad = rows.filter((r) => !r.ok);
  if (bad.length === 0) {
    console.log(`All ${rows.length} Sepolia contracts have the expected owner.`);
    return 0;
  }
  console.log(`${bad.length} of ${rows.length} Sepolia contracts have an unexpected owner:\n`);
  for (const r of bad) {
    console.log(`- ${r.name} (${r.address ?? 'address not found'})`);
    console.log(`  - expected: ${r.expected}`);
    console.log(`  - actual: ${r.actual ?? 'no owner returned'}`);
  }
  return 1;
}

main().then(
  (code) => (process.exitCode = code),
  (err) => {
    console.error(`Could not check owners: ${err.message}`);
    process.exitCode = 2;
  }
);
