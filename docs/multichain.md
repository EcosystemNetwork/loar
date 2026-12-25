# Multichain LOAR: off-chain first, anchor on Ethereum, Robinhood or Solana

Status: phase 0 landed on `feat/multichain-foundation` (2026-12-24). Later phases are planned, not built.

## The model

**Every universe starts off-chain.** It is a Firestore record with an owner, wiki, canvas
and media, and no contract, token or gas. Creating one is free and instant.

**Anchoring is optional and later.** The owner can anchor a universe on **one** network
when they want a token, NFTs, governance or on-chain provenance. The universe keeps
its id, wiki and history; anchoring adds an `anchor` record next to it.

| Family | Testnet | Mainnet | Contracts |
| --- | --- | --- | --- |
| Ethereum | Sepolia `11155111` | Ethereum `1` | EVM suite (`apps/contracts`) — live on Sepolia |
| Robinhood Chain | `46630` (verified via `eth_chainId`) | `4663` (RPC unverified) | Same EVM suite — not deployed yet |
| Solana | devnet | mainnet-beta | Anchor program (`apps/programs`) — devnet only |

The network list lives in one place: `packages/abis/src/networks.ts` (`@loar/abis/networks`).
Nothing else should hardcode chain ids, RPCs or explorer URLs.

## What is wrong today

- **Universe id = contract address.** The Firestore id is the `UniverseManager` clone
  address (or Solana PDA), so a universe can't exist before it's deployed, and can't
  move chains. Off-chain rows were bolted on with fake ids (`fun_<uuid>`).
- **Chain is encoded three ways.** `chainNamespace` (`eip155` / `solana` / `offchain` /
  missing), `chainId` (often missing → assumed Sepolia), `solanaCluster`.
- **Sepolia is hardcoded.** ~55 `11155111` and ~90 `sepolia` references on the server,
  ~45 in web; `getChainClient()` defaults to Sepolia; `verifyMintTx` assumes it.
- **Two create flows.** `universes.create` (requires a mint tx) vs `createForFun`
  (off-chain, rate-limited, "fun" type). Creators have to choose up front.
- **Web is EVM-only.** `configs/chains.ts` lists Sepolia + mainnet; Solana was removed
  from the picker in June even though the server still mints on Solana.

## Data model (target)

```ts
// cinematicUniverses/{id}
{
  id: 'u_<uuid>',            // new universes; legacy ids (0x…, PDA, fun_…) stay as they are
  network: 'offchain' | NetworkKey,
  anchor?: {
    network: NetworkKey,
    address: string,         // Universe clone (EVM) or PDA (Solana)
    txHash: string,
    tokenAddress?: string, governanceAddress?: string,
    anchoredAt: Timestamp,
    anchoredBy: string,
  },
  // legacy fields kept for reads during migration: chainNamespace, chainId, solanaCluster, address
}
```

`resolveUniverseNetwork(doc)` turns every historical shape into
`{ mode: 'offchain' } | { mode: 'onchain', network } | { mode: 'unknown' }`. All
chain-dependent code goes through it.

## Phases

**0 — Foundation (done).** `@loar/abis/networks`: registry of the six networks,
explorer helpers, `anchorableNetworks()`, `resolveUniverseNetwork()` with tests for
every legacy shape. No behaviour change.

**1 — Server reads by network.**
- `getChainClient(network)` and `rpcFor(network)` from the registry; remove the Sepolia default.
- `verifyMintTx` / `chain-verify` take a network and check that network's `UniverseManager`.
- `indexer_universes` keys and node counts use the universe's resolved chain id.
- Backfill script (dry run by default): write `network` on every universe doc.
- Fix rows written with the wrong shape (e.g. the off-chain Greenwood universe was written
  as `chainNamespace: 'eip155'` and would resolve as Sepolia).

**2 — One create flow.**
- `universes.create` creates off-chain only, with a `u_<uuid>` id. `createForFun`
  becomes an alias. Free-plan universe limits (PR #95) apply here.
- Entity, canvas, wiki and credit-pool code must not assume the id is an address.
  Audit every `0x[a-f0-9]{40}` validator on universe ids (`universeAddressSchema`).

**3 — Anchor flow.** `universes.anchor({ universeId, network })`:
- EVM (Sepolia, Robinhood): UniverseManager `createUniverse` → store `anchor`.
  Token launch stays a separate step (`finalizeTokenDeployment`).
- Solana: existing `services/solana/universe-init.ts` → store `anchor`.
- One anchor per universe; re-anchoring elsewhere is out of scope.

**4 — Contracts on Robinhood Chain testnet.** Deploy the EVM suite with Foundry, add
addresses to `addresses.ts`, flip `anchoringEnabled`. Collection contract for
Greenwood Outlaws (CharacterNFT) goes here.

**5 — Web.** Network picker in create/anchor (Off-chain · Ethereum · Robinhood · Solana),
wagmi config gains Robinhood chains, explorer links from the registry, Solana back in
the picker.

**6 — Indexer / event listener per network.** Ponder config and the event listener
iterate `anchorableNetworks()`.

## Open questions (must answer before phase 3/4)

1. **Wallets on Robinhood Chain.** Most users sign in with email (Circle developer-controlled
   wallets). Does Circle support Robinhood Chain? If not: server relayer that anchors on the
   user's behalf, or require an external wallet (Reown/WalletConnect) for Robinhood.
2. **Uniswap v4 on Robinhood Chain.** Token launch uses a v4 hook + LP locker. If there is no
   PoolManager there, Robinhood universes anchor without a token until one exists.
3. **Mainnets.** Testnets first for every family; mainnet anchoring stays off until audit.
4. **Who pays gas.** Creator wallet vs platform-sponsored anchoring (credits?).
