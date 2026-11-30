/**
 * POST /api/faucet/sepolia — drip a little Sepolia ETH to the signed-in
 * user's Circle wallet. See lib/sepolia-drip.ts for the policy.
 */
import { Hono } from 'hono';
import { createPublicClient, createWalletClient, getAddress, http, isAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { verifySessionToken } from '../lib/siwe';
import { db, firebaseAvailable } from '../lib/firebase';
import { decideDrip, readDripConfig, redactSecret, SEPOLIA_CHAIN_ID } from '../lib/sepolia-drip';

export const sepoliaDripRoutes = new Hono();

const memLast = new Map<string, number>();
const memDaily = new Map<string, number>();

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

async function lastSentAt(address: string): Promise<number | null> {
  if (firebaseAvailable) {
    const snap = await db.collection('sepoliaDrips').doc(address).get();
    const value = snap.exists ? snap.data()?.lastSentAt : null;
    return typeof value === 'number' ? value : null;
  }
  return memLast.get(address) ?? null;
}

async function dailyCount(day: string): Promise<number> {
  if (firebaseAvailable) {
    const snap = await db.collection('sepoliaDripDays').doc(day).get();
    const value = snap.exists ? snap.data()?.count : 0;
    return typeof value === 'number' ? value : 0;
  }
  return memDaily.get(day) ?? 0;
}

async function markSent(address: string, day: string, now: number, txHash: string): Promise<void> {
  if (firebaseAvailable) {
    await db
      .collection('sepoliaDrips')
      .doc(address)
      .set({ lastSentAt: now, txHash, updatedAt: new Date() });
    const ref = db.collection('sepoliaDripDays').doc(day);
    const snap = await ref.get();
    const count = (snap.exists ? Number(snap.data()?.count ?? 0) : 0) + 1;
    await ref.set({ count, updatedAt: new Date() });
    return;
  }
  memLast.set(address, now);
  memDaily.set(day, (memDaily.get(day) ?? 0) + 1);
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
  const [sentAt, count] = await Promise.all([lastSentAt(recipient.toLowerCase()), dailyCount(day)]);
  const decision = decideDrip({
    configured: true,
    balanceWei,
    minBalanceWei: config.minBalanceWei,
    lastSentAt: sentAt,
    now,
    cooldownMs: config.cooldownMs,
    dailyCount: count,
    dailyCap: config.dailyCap,
  });

  if (decision.action === 'skip') {
    return c.json({
      status: decision.status,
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
      return c.json({
        status: 'sponsor_empty',
        balanceWei: balanceWei.toString(),
        chainId: SEPOLIA_CHAIN_ID,
      });
    }
    const walletClient = createWalletClient({ account, chain: sepolia, transport });
    const txHash = await walletClient.sendTransaction({
      to: recipient,
      value: config.amountWei,
      chain: sepolia,
    });
    await markSent(recipient.toLowerCase(), day, now, txHash);
    return c.json({
      status: 'sent',
      txHash,
      amountWei: config.amountWei.toString(),
      balanceWei: balanceWei.toString(),
      chainId: SEPOLIA_CHAIN_ID,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'drip failed';
    console.error('[drip] send failed:', redactSecret(message, config.privateKey));
    return c.json({ error: 'Sepolia drip failed. Try a public faucet.' }, 502);
  }
});
