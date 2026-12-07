/**
 * POST /api/faucet/sepolia — drip a little Sepolia ETH to the signed-in
 * user's Circle wallet. See lib/sepolia-drip.ts for the policy.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { createPublicClient, createWalletClient, getAddress, http, isAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { verifySessionToken } from '../lib/siwe';
import { db, firebaseAvailable } from '../lib/firebase';
import {
  createMemoryDripLedger,
  nextDripQuota,
  readDripConfig,
  redactSecret,
  SEPOLIA_CHAIN_ID,
  type ReserveResult,
} from '../lib/sepolia-drip';

export const sepoliaDripRoutes = new Hono();

const memoryLedger = createMemoryDripLedger();

function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function sessionToken(
  cookieHeader: string | undefined,
  authorization: string | undefined
): string | undefined {
  if (authorization?.startsWith('Bearer ')) return authorization.slice(7).trim() || undefined;
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(/(?:^|;\s*)siwe-session=([^;]+)/);
  return match?.[1];
}

function asMillis(value: unknown): number | null {
  if (typeof value === 'number') return value;
  return null;
}

/**
 * Claim the per-wallet cooldown and the daily cap in one transaction before
 * the transfer is broadcast. Overlapping requests re-read the updated quota
 * instead of all observing the old count.
 */
async function reserveDrip(input: {
  address: string;
  day: string;
  now: number;
  balanceWei: bigint;
  minBalanceWei: bigint;
  cooldownMs: number;
  dailyCap: number;
  reservationId: string;
}): Promise<ReserveResult> {
  if (!firebaseAvailable) return memoryLedger.reserve(input);

  const dripRef = db.collection('sepoliaDrips').doc(input.address);
  const dayRef = db.collection('sepoliaDripDays').doc(input.day);
  return db.runTransaction(async (tx) => {
    const [dripSnap, daySnap] = await Promise.all([tx.get(dripRef), tx.get(dayRef)]);
    const current = {
      lastSentAt: asMillis(dripSnap.exists ? dripSnap.data()?.lastSentAt : null),
      dailyCount: daySnap.exists ? Number(daySnap.data()?.count ?? 0) : 0,
    };
    const { result, next } = nextDripQuota(current, { ...input, configured: true });
    if (!result.reserved) return result;
    tx.set(
      dripRef,
      {
        lastSentAt: next.lastSentAt,
        reservationId: input.reservationId,
        pending: true,
        previousLastSentAt: current.lastSentAt,
        updatedAt: new Date(),
      },
      { merge: true }
    );
    tx.set(dayRef, { count: next.dailyCount, updatedAt: new Date() }, { merge: true });
    return result;
  });
}

async function releaseDrip(input: {
  address: string;
  day: string;
  reservationId: string;
  previousLastSentAt: number | null;
}): Promise<void> {
  if (!firebaseAvailable) {
    await memoryLedger.release(input);
    return;
  }
  const dripRef = db.collection('sepoliaDrips').doc(input.address);
  const dayRef = db.collection('sepoliaDripDays').doc(input.day);
  await db.runTransaction(async (tx) => {
    const dripSnap = await tx.get(dripRef);
    if (!dripSnap.exists || dripSnap.data()?.reservationId !== input.reservationId) return;
    const daySnap = await tx.get(dayRef);
    const count = Math.max(0, (daySnap.exists ? Number(daySnap.data()?.count ?? 1) : 1) - 1);
    tx.set(
      dripRef,
      {
        lastSentAt: input.previousLastSentAt,
        reservationId: null,
        pending: false,
        updatedAt: new Date(),
      },
      { merge: true }
    );
    tx.set(dayRef, { count, updatedAt: new Date() }, { merge: true });
  });
}

async function commitDrip(address: string, reservationId: string, txHash: string): Promise<void> {
  if (!firebaseAvailable) {
    await memoryLedger.commit({ address, reservationId, txHash });
    return;
  }
  const dripRef = db.collection('sepoliaDrips').doc(address);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(dripRef);
    if (!snap.exists || snap.data()?.reservationId !== reservationId) return;
    tx.set(
      dripRef,
      { txHash, pending: false, reservationId: null, updatedAt: new Date() },
      { merge: true }
    );
  });
}

async function findRecipient(sessionAddress: string): Promise<`0x${string}` | null> {
  if (!firebaseAvailable) return null;
  const variants = [
    ...new Set([
      sessionAddress,
      sessionAddress.toLowerCase(),
      isAddress(sessionAddress) ? getAddress(sessionAddress) : sessionAddress,
    ]),
  ];
  const accounts = await db
    .collection('userAccounts')
    .where('walletAddress', 'in', variants)
    .limit(1)
    .get();
  if (!accounts.empty) {
    const addr = accounts.docs[0].data()?.walletAddress;
    if (typeof addr === 'string' && addr.startsWith('0x')) return addr as `0x${string}`;
  }
  const wallets = await db
    .collection('circleWallets')
    .where('address', 'in', variants)
    .limit(1)
    .get();
  if (!wallets.empty) {
    const addr = wallets.docs[0].data()?.address;
    if (typeof addr === 'string' && addr.startsWith('0x')) return addr as `0x${string}`;
  }
  return null;
}

sepoliaDripRoutes.post('/', async (c) => {
  const token = sessionToken(c.req.header('cookie'), c.req.header('authorization'));
  if (!token) return c.json({ error: 'Not authenticated' }, 401);
  const payload = await verifySessionToken(token);
  if (!payload?.sub) return c.json({ error: 'Invalid session' }, 401);

  const config = readDripConfig();
  if (!config.privateKey) {
    return c.json({ status: 'unconfigured', chainId: SEPOLIA_CHAIN_ID });
  }

  const sessionAddress = isAddress(payload.sub) ? getAddress(payload.sub) : payload.sub;
  const recipient = await findRecipient(sessionAddress);
  if (!recipient) {
    return c.json({ error: 'No wallet found for this account. Please re-login.' }, 403);
  }

  const rpc = process.env.RPC_URL ?? process.env.PONDER_RPC_URL_2 ?? '';
  if (!rpc) {
    return c.json({ status: 'unconfigured', chainId: SEPOLIA_CHAIN_ID });
  }

  const transport = http(rpc);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  let balanceWei = 0n;
  try {
    balanceWei = await publicClient.getBalance({ address: recipient });
  } catch (err) {
    console.error('[drip] balance read failed:', err instanceof Error ? err.message : err);
    return c.json({ error: 'Could not read your Sepolia balance' }, 502);
  }

  const now = Date.now();
  const day = dayKey(now);
  const reservationId = crypto.randomUUID();
  const reserved = await reserveDrip({
    address: recipient.toLowerCase(),
    day,
    now,
    balanceWei,
    minBalanceWei: config.minBalanceWei,
    cooldownMs: config.cooldownMs,
    dailyCap: config.dailyCap,
    reservationId,
  });
  if (!reserved.reserved) {
    return c.json({
      status: reserved.status,
      balanceWei: balanceWei.toString(),
      chainId: SEPOLIA_CHAIN_ID,
    });
  }

  try {
    const account = privateKeyToAccount(config.privateKey);
    const sponsorBalance = await publicClient.getBalance({ address: account.address });
    const gasPrice = await publicClient.getGasPrice().catch(() => 2_000_000_000n);
    const reserve = gasPrice * 50_000n;
    if (sponsorBalance < config.amountWei + reserve) {
      console.error('[drip] sponsor wallet is below the drip amount');
      await releaseDrip({
        address: recipient.toLowerCase(),
        day,
        reservationId,
        previousLastSentAt: reserved.previousLastSentAt,
      });
      return c.json({
        status: 'sponsor_empty',
        balanceWei: balanceWei.toString(),
        chainId: SEPOLIA_CHAIN_ID,
      });
    }
    const walletClient = createWalletClient({ account, chain: sepolia, transport });
    let txHash: `0x${string}`;
    try {
      txHash = await walletClient.sendTransaction({
        to: recipient,
        value: config.amountWei,
        chain: sepolia,
      });
    } catch (err) {
      // The transfer never left the sponsor wallet. Give the quota back.
      await releaseDrip({
        address: recipient.toLowerCase(),
        day,
        reservationId,
        previousLastSentAt: reserved.previousLastSentAt,
      }).catch((releaseErr) => {
        console.error('[drip] failed to release quota after a send error:', releaseErr);
      });
      const message = err instanceof Error ? err.message : 'drip failed';
      console.error('[drip] send failed:', redactSecret(message, config.privateKey));
      return c.json({ error: 'Sepolia drip failed. Try a public faucet.' }, 502);
    }
    try {
      await commitDrip(recipient.toLowerCase(), reservationId, txHash);
    } catch (err) {
      // The ETH already moved. Releasing the quota here would let the same
      // wallet drip again. Keep the reservation and log the bookkeeping miss.
      console.error(
        '[drip] broadcast succeeded but quota commit failed:',
        txHash,
        err instanceof Error ? err.message : err
      );
    }
    return c.json({
      status: 'sent',
      txHash,
      amountWei: config.amountWei.toString(),
      balanceWei: balanceWei.toString(),
      chainId: SEPOLIA_CHAIN_ID,
    });
  } catch (err) {
    await releaseDrip({
      address: recipient.toLowerCase(),
      day,
      reservationId,
      previousLastSentAt: reserved.previousLastSentAt,
    }).catch((releaseErr) => {
      console.error('[drip] failed to release quota after a send error:', releaseErr);
    });
    const message = err instanceof Error ? err.message : 'drip failed';
    console.error('[drip] send failed:', redactSecret(message, config.privateKey));
    return c.json({ error: 'Sepolia drip failed. Try a public faucet.' }, 502);
  }
});
