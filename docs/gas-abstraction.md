# Gas Abstraction

LOAR users never sign or pay gas from the browser. All EVM contract writes
are server-signed via Circle's Developer-Controlled Wallets (KMS). For
ERC-4337 smart-account flows we additionally proxy a paymaster RPC.

## Server-Signed Writes (Primary Path)

The web client routes every write through `POST /api/tx/write` and gets back
a transaction hash. The server signs and broadcasts using the user's
Circle-custodied wallet — no private key ever touches the client, and the
user never sees a gas prompt.

```
User action (mint / vote / createUniverse)
    │
    ▼
useWriteContract / useSendTransaction  (apps/web/src/hooks/useCircleWrite.ts)
    │  POST /api/tx/write { address, abi, functionName, args, value }
    ▼
Server                                  (apps/server/src/routes/tx.ts)
    │  Circle Developer-Controlled Wallet → KMS sign → broadcast
    ▼
Chain                                   { txHash }
```

Gas is paid from the wallet's own balance. Circle reports a mined
transaction as `CONFIRMED` and only later (sometimes never, inside our poll
window) as `COMPLETE`. `POST /api/tx/write` treats both as success and returns
the hash. It used to wait only for `COMPLETE`, time out, and respond 500 with
`Transaction ended in state: CONFIRMED` after the contract was already
deployed — a retry then minted a second universe and neither was saved.

Retries of the same create send an `idempotencyKey`. The server stores the
Circle tx id and replays it instead of submitting again.

### Recovering a confirmed deploy that was never saved

If a create confirmed on Sepolia before this fix (or registration failed
afterwards), the contract exists and `/studio` does not list it. Two ways in:

1. Sign in as that wallet and open Create again with the **same universe
   name**. The page calls `universes.recoverMine`, which scans recent
   `UniverseCreated` logs for the wallet, reads name/image/description off
   the universe contract, and writes the Firestore row. A matching name is
   not deployed a second time.
2. Call `universes.recoverMine` with an explicit `{ txHash, chainId: 11155111 }`
   while authenticated as the deployer. The tx must be the mint, and
   `UniverseCreated.creator` must be the session wallet. Look the hash up on
   Sepolia Etherscan for the Circle address (internal txs to
   `UniverseManager`). The default scan covers
   `UNIVERSE_RECOVER_LOOKBACK_BLOCKS` (8000, about a day on Sepolia). Older
   mints need the explicit hash.

### Empty wallets

New Circle EOAs have no ETH. `POST /api/faucet/sepolia` drips a small amount
from `SEPOLIA_DRIP_PRIVATE_KEY` when that key is set and funded. When it is
not set the route returns `{ status: "unconfigured" }` and Create for Fun
saves a private off-chain universe so the creator can add canon without
hunting for testnet ETH. Public faucet links point at Google Cloud's Web3
faucet and the PoW faucet — Alchemy's Sepolia faucet refuses wallets that
do not already hold 0.001 mainnet ETH.

## ERC-4337 Paymaster Proxy (Optional)

For smart-account / UserOperation flows, the server exposes a paymaster
proxy at `POST /api/paymaster/sponsor`. Provider is pluggable so we are not
locked into one vendor — resolved in order:

1. `PIMLICO_API_KEY` → Pimlico v2 RPC
2. `BICONOMY_API_KEY` → Biconomy v2 RPC
3. (none) → 503 `NOT_CONFIGURED`

Per-user daily cap defaults to 50 sponsored ops, enforced through the shared
rate limiter (Redis-backed). Configure with:

| Variable                      | Purpose                                            |
| ----------------------------- | -------------------------------------------------- |
| `PIMLICO_API_KEY`             | Pimlico paymaster API key                          |
| `BICONOMY_API_KEY`            | Biconomy paymaster API key                         |
| `PAYMASTER_DAILY_LIMIT`       | Max sponsored ops per wallet per day (default 50)  |
| `PAYMASTER_DEFAULT_CHAIN_ID`  | Chain id when request omits one (default 11155111) |
| `PAYMASTER_SPONSORED_ACTIONS` | Optional comma-separated function-name allowlist   |

See [apps/server/src/routes/paymaster.ts](../apps/server/src/routes/paymaster.ts).

## Safety Rails

- Allowed chain ids are pinned to Ethereum Sepolia (11155111) — the only live
  network. Calls on other chains are rejected so a caller cannot drain the
  paymaster balance against unrelated networks. Base/Solana chain ids would be
  added here when those planned future chains go live.
- Auth required — only signed-in users get sponsored gas.
- Quota is anchored to the authenticated session uid, with a secondary
  per-sender bucket so a compromised session cannot funnel all of its quota
  into a single smart account.
- Optional `PAYMASTER_SPONSORED_ACTIONS` allowlist rejects function names
  outside the configured set — useful in prod to block arbitrary calls.
