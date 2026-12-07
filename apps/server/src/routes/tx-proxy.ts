/**
 * Circle Transaction Proxy — Server-side contract execution
 *
 * POST /api/tx/write — Execute a contract call via Circle DCW
 *
 * Since Circle Developer Controlled Wallets are server-managed,
 * all contract writes must be proxied through this endpoint.
 * The server encodes calldata, signs via Circle's KMS, and broadcasts.
 *
 * Authentication: Uses the existing siwe-session JWT cookie.
 * The JWT sub (wallet address) is mapped to the Circle wallet ID.
 */
import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { verifySessionToken } from '../lib/siwe';
import { executeTransaction, getTransactionStatus } from '../lib/circle-wallets';
import { circleTxOutcome, resolveCirclePoll } from '../lib/circle-tx-state';
import {
  claimIdempotencyKey,
  IdempotencyPayloadMismatch,
  idempotencyDocId,
  isValidIdempotencyKey,
  saveIdempotentTxId,
} from '../lib/tx-idempotency';
import { isContractAllowed } from '../lib/contract-allowlist';
import { consumeRateLimit } from '../middleware/rate-limit';
import { db, firebaseAvailable } from '../lib/firebase';
import { encodeFunctionData, getAddress, isAddress, type Abi } from 'viem';

export const txProxyRoutes = new Hono();

const COOKIE_NAME = 'siwe-session';

/**
 * Session JWT from the web's httpOnly cookie, or from `Authorization: Bearer`
 * for the mobile app (SecureStore token, no cookie jar). Same token, same
 * verification either way.
 */
function sessionToken(c: Context): string | undefined {
  const cookie = getCookie(c, COOKIE_NAME);
  if (cookie) return cookie;
  const auth = c.req.header('Authorization');
  return auth?.startsWith('Bearer ') ? auth.slice(7).trim() || undefined : undefined;
}

/**
 * F8: optional per-selector allowlist. The contract allowlist gates *which
 * contract* the signing oracle will call, but not *which function* — a raw
 * `data` payload or an arbitrary `{abi,functionName}` can still invoke any
 * method on an allowlisted contract (e.g. an admin function the caller's
 * Circle wallet happens to be authorised for). When
 * `TX_PROXY_ALLOWED_SELECTORS` is set (comma-separated 4-byte hex, e.g.
 * "0xa9059cbb,0x095ea7b3") only those function selectors are executed.
 * Unset ⇒ allow any selector (no behaviour change).
 */
const ALLOWED_SELECTORS = new Set(
  (process.env.TX_PROXY_ALLOWED_SELECTORS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^0x[0-9a-f]{8}$/.test(s))
);

/** First 4 bytes of calldata as `0x` + 8 lowercase hex, or null if too short. */
function selectorOf(calldata: string): string | null {
  return /^0x[0-9a-fA-F]{8}/.test(calldata) ? calldata.slice(0, 10).toLowerCase() : null;
}

/** Resolve the Circle wallet for the authenticated user. */
async function resolveWallet(
  address: string
): Promise<{ walletId: string; address: string } | null> {
  // The session `sub` is checksummed (issueSessionToken), but Circle returns
  // lowercase addresses and circle-auth stores them verbatim — an exact `==`
  // match never resolved, so every Circle-backed tx failed with "No Circle
  // wallet found". Match every casing the address could have been stored in.
  const variants = [
    ...new Set([
      address,
      address.toLowerCase(),
      isAddress(address) ? getAddress(address) : address,
    ]),
  ];

  // Look up by wallet address → find the user account
  if (firebaseAvailable) {
    const snapshot = await db
      .collection('userAccounts')
      .where('walletAddress', 'in', variants)
      .limit(1)
      .get();

    if (!snapshot.empty) {
      const data = snapshot.docs[0].data();
      return { walletId: data.walletId, address: data.walletAddress };
    }

    // Also check circleWallets collection
    const walletSnapshot = await db
      .collection('circleWallets')
      .where('address', 'in', variants)
      .limit(1)
      .get();

    if (!walletSnapshot.empty) {
      const data = walletSnapshot.docs[0].data();
      return { walletId: data.walletId, address: data.address };
    }
  }

  return null;
}

/**
 * POST /api/tx/write
 *
 * Execute a contract call via Circle wallet.
 *
 * Body: either
 *   { address, abi, functionName, args?, value?, chainId? }   // ABI-encoded call
 * or
 *   { address, data: "0x…", value?, chainId? }                // pre-encoded calldata
 */
txProxyRoutes.post('/write', async (c) => {
  // Auth check
  const token = sessionToken(c);
  if (!token) {
    return c.json({ error: 'Not authenticated' }, 401);
  }

  const payload = await verifySessionToken(token);
  if (!payload?.sub) {
    return c.json({ error: 'Invalid session' }, 401);
  }

  const walletAddress = payload.sub;

  // Per-user cap — the global /tx rate limit is keyed on IP, but a compromised
  // session can reach us from anywhere. Cap each authenticated identity at
  // 20/min and 200/day independently so one hot wallet can't drain Circle's
  // quota or your gas budget.
  const perMinute = await consumeRateLimit(
    `txproxy:min:${walletAddress.toLowerCase()}`,
    60_000,
    20
  );
  if (perMinute.blocked) {
    return c.json({ error: 'Too many transactions — try again in a minute' }, 429);
  }
  const perDay = await consumeRateLimit(
    `txproxy:day:${walletAddress.toLowerCase()}`,
    24 * 60 * 60_000,
    200
  );
  if (perDay.blocked) {
    return c.json({ error: 'Daily transaction limit reached' }, 429);
  }

  // Parse request
  const body = await c.req.json<{
    address: string;
    abi?: Abi;
    functionName?: string;
    args?: any[];
    data?: `0x${string}`;
    value?: string;
    chainId?: number;
    /** If true, return as soon as Circle accepts the tx. Caller polls
     *  GET /api/tx/status/:txId until state is terminal. */
    async?: boolean;
    /**
     * Client-generated stable id for this logical action (a universe create).
     * Retries with the same key replay the original Circle tx instead of
     * deploying another contract.
     */
    idempotencyKey?: string;
  }>();

  if (!body.address) {
    return c.json({ error: 'Missing address' }, 400);
  }
  const hasAbiCall = !!(body.abi && body.functionName);
  const hasRawCall = !!body.data;
  if (!hasAbiCall && !hasRawCall) {
    return c.json({ error: 'Provide either {abi,functionName} or {data}' }, 400);
  }

  // Allowlist enforcement — the server is a signing oracle, so callers can
  // only ask us to sign calls to contracts we know about. Anything else would
  // let a compromised session drain funds (e.g. approve to attacker-spender).
  const chainId = body.chainId ?? 11155111;
  const allowed = await isContractAllowed(chainId, body.address);
  if (!allowed) {
    return c.json(
      {
        error: `Contract ${body.address} on chain ${chainId} is not in the allowlist`,
      },
      403
    );
  }

  // Resolve Circle wallet
  const wallet = await resolveWallet(walletAddress);
  if (!wallet) {
    return c.json(
      {
        error: 'No Circle wallet found for this account. Please re-login.',
      },
      403
    );
  }

  try {
    // Build calldata — either encode the ABI call or pass raw bytes through.
    let calldata: `0x${string}`;
    if (hasRawCall) {
      const raw = body.data!;
      // Calldata must be even-length hex; Circle's SDK rejects odd-length
      // upstream but only after a 60s poll, so fail fast here.
      if (!/^0x[0-9a-fA-F]*$/.test(raw) || raw.length % 2 !== 0) {
        return c.json({ error: 'data must be 0x-prefixed even-length hex' }, 400);
      }
      calldata = raw;
    } else {
      calldata = encodeFunctionData({
        abi: body.abi!,
        functionName: body.functionName!,
        args: body.args ?? [],
      });
    }

    // F8: enforce the optional function-selector allowlist.
    const selector = selectorOf(calldata);
    const selectorsRequired =
      process.env.NODE_ENV === 'production' && process.env.TX_PROXY_ALLOW_ANY_SELECTOR !== 'true';
    if (selectorsRequired && ALLOWED_SELECTORS.size === 0) {
      return c.json(
        {
          error:
            'TX_PROXY_ALLOWED_SELECTORS is not set. Refusing to sign arbitrary calls on allowlisted contracts.',
        },
        403
      );
    }
    if (ALLOWED_SELECTORS.size > 0 && (!selector || !ALLOWED_SELECTORS.has(selector))) {
      return c.json(
        {
          error: `Function selector ${selector ?? '(none)'} is not permitted by this deployment`,
        },
        403
      );
    }

    const idempotencyKey = (body.idempotencyKey ?? '').trim();
    if (
      body.idempotencyKey != null &&
      body.idempotencyKey !== '' &&
      !isValidIdempotencyKey(idempotencyKey)
    ) {
      return c.json({ error: 'Invalid idempotencyKey' }, 400);
    }
    const idemDocId = idempotencyKey ? idempotencyDocId(wallet.walletId, idempotencyKey) : null;

    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          address: body.address.toLowerCase(),
          calldata,
          value: body.value ?? '0',
          chainId,
        })
      )
      .digest('hex');

    if (idemDocId) {
      let existing;
      try {
        existing = await claimIdempotencyKey(idemDocId, walletAddress, payloadHash);
      } catch (err) {
        if (err instanceof IdempotencyPayloadMismatch) {
          return c.json({ error: err.message }, 409);
        }
        throw err;
      }
      if (existing?.txId) {
        const status = await getTransactionStatus(existing.txId);
        const decision = resolveCirclePoll({
          state: status.state,
          txHash: status.txHash,
          timedOut: true,
        });
        if (decision.action === 'return' && status.txHash) {
          return c.json({
            txHash: status.txHash,
            txId: status.txId,
            state: status.state,
            idempotentReplay: true,
            ownershipRecorded: true,
          });
        }
        if (circleTxOutcome(status.state) === 'failed') {
          return c.json(
            {
              error: `Previous attempt ended in state: ${status.state}. Start a new create to try again.`,
              state: status.state,
              txHash: status.txHash ?? null,
            },
            409
          );
        }
        return c.json(
          {
            error: `A transaction for this action is still ${status.state}. Wait a moment and retry — we will not submit a second one.`,
            txId: status.txId,
            state: status.state,
          },
          409
        );
      }
      if (existing?.pending && !existing.txId) {
        return c.json(
          {
            error:
              'A transaction for this action is already being submitted. Wait a moment and retry — we will not submit a second one.',
          },
          409
        );
      }
    }

    // Execute via Circle. The idempotency key is forwarded so Circle itself
    // replays the original tx if our record was lost between accept and poll.
    const result = await executeTransaction({
      walletId: wallet.walletId,
      contractAddress: body.address,
      calldata,
      chainId,
      value: body.value,
      async: body.async === true,
      idempotencyKey: idempotencyKey || undefined,
      onAccepted: idemDocId
        ? async ({ txId }) => {
            await saveIdempotentTxId(idemDocId, txId, walletAddress);
          }
        : undefined,
    });

    // SRV-4: record ownership with retries. Circle assigns the txId, so we
    // cannot pre-reserve; the previous code performed a single write and
    // returned a 500 on failure while the tx was already in-flight — the
    // user then saw the request fail, retried, paid gas twice. Instead:
    //   1. Retry the doc write up to 3× with backoff so transient Firestore
    //      blips don't leave an unpollable tx.
    //   2. If every retry fails, still return txId/txHash but flag the
    //      caller so they can show "submitted but un-pollable" and use the
    //      explorer link. Swallowing the in-flight tx is always wrong.
    let ownershipRecorded = false;
    if (firebaseAvailable && result.txId) {
      for (let attempt = 0; attempt < 3 && !ownershipRecorded; attempt++) {
        try {
          await db
            .collection('circleTxs')
            .doc(result.txId)
            .set({
              walletAddress: walletAddress.toLowerCase(),
              contractAddress: body.address,
              chainId,
              functionName: body.functionName ?? null,
              selector: selector ?? null,
              createdAt: new Date(),
            });
          ownershipRecorded = true;
        } catch (err) {
          if (attempt === 2) {
            console.error(
              `[TX] ownership record failed after 3 attempts (tx ${result.txId} is in-flight):`,
              err
            );
            break;
          }
          await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        }
      }
    }

    // Track analytics
    void import('../lib/analytics').then(({ captureServerEvent }) =>
      captureServerEvent('tx:circle_write', {
        distinctId: walletAddress,
        functionName: body.functionName ?? 'raw',
        txHash: result.txHash,
        async: body.async === true,
      })
    );

    return c.json({
      txHash: result.txHash,
      txId: result.txId,
      state: result.state,
      // SRV-4: surface the ownership-record state so the client can render a
      // "submitted, not trackable — check explorer" fallback if persistence
      // failed. Only meaningful in async mode.
      ownershipRecorded,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transaction failed';
    console.error('[TX] Circle transaction failed:', err);
    return c.json({ error: message }, 500);
  }
});

/**
 * GET /api/tx/status/:txId
 *
 * Poll the current state of a Circle transaction. Only the wallet that
 * submitted the tx can read its status — otherwise a session could enumerate
 * other users' tx ids.
 */
txProxyRoutes.get('/status/:txId', async (c) => {
  const token = sessionToken(c);
  if (!token) {
    return c.json({ error: 'Not authenticated' }, 401);
  }
  const payload = await verifySessionToken(token);
  if (!payload?.sub) {
    return c.json({ error: 'Invalid session' }, 401);
  }
  const walletAddress = payload.sub.toLowerCase();

  const txId = c.req.param('txId');
  if (!txId) {
    return c.json({ error: 'Missing txId' }, 400);
  }

  // Ownership check — if we have a Firestore record, the session's address
  // must match. Unknown txIds (no record) are rejected; this avoids leaking
  // Circle state to anyone who can guess a UUID.
  if (firebaseAvailable) {
    const doc = await db.collection('circleTxs').doc(txId).get();
    if (!doc.exists) {
      return c.json({ error: 'Transaction not found' }, 404);
    }
    const owner = doc.data()?.walletAddress;
    if (owner !== walletAddress) {
      return c.json({ error: 'Not authorized for this transaction' }, 403);
    }
  }

  try {
    const result = await getTransactionStatus(txId);
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Status lookup failed';
    return c.json({ error: message }, 500);
  }
});
