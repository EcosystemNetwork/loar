/**
 * Agent self-registration — headless sign-up for AI agents (no human form).
 *
 *   GET  /api/agents/manifest           — machine-readable entry point for agents
 *   GET  /api/agents/challenge?address= — server-built message + one-time nonce
 *   POST /api/agents/register           — { message, signature, name? } → API key
 *
 * Identity is an EVM keypair the agent generates itself. Signing the
 * challenge proves control of the address; the account uid is the lowercased
 * address (same as a wallet login), so the agent shows up as an ordinary
 * LOAR user with its own credits, entities and ENS subnames.
 *
 * Guard rails:
 *   - nonce is one-time and expires in 2 minutes (shared SIWE nonce store)
 *   - the key carries AGENT_SELF_REGISTER_SCOPES only: no platform payments,
 *     no MCP relay, no admin
 *   - agent accounts are created WITHOUT the signup credit grant, so this
 *     endpoint can't be used to farm credits
 *   - at most MAX_ACTIVE_AGENT_KEYS live self-registered keys per address
 */
import { Hono } from 'hono';
import { getAddress, recoverMessageAddress } from 'viem';
import { generateNonce, consumeNonce } from '../lib/siwe';
import {
  AGENT_SELF_REGISTER_SCOPES,
  API_KEY_SCOPES,
  generateApiKey,
  listApiKeys,
} from '../lib/apiKeys';
import { db, firebaseAvailable } from '../lib/firebase';

export const agentRoutes = new Hono();

const HEADER = 'loar.fun agent registration';
const KEY_NAME_PREFIX = 'agent-self:';
const KEY_TTL_DAYS = 90;
const MAX_ACTIVE_AGENT_KEYS = 5;
const CHALLENGE_TTL_MS = 2 * 60 * 1000; // matches the nonce TTL in lib/siwe
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function publicBase(): string {
  return (process.env.PUBLIC_BASE_URL ?? 'https://loar.fun').replace(/\/$/, '');
}

export function buildChallenge(address: string, nonce: string, now = new Date()): string {
  const exp = new Date(now.getTime() + CHALLENGE_TTL_MS);
  return [
    HEADER,
    `Address: ${getAddress(address)}`,
    `Nonce: ${nonce}`,
    `Issued At: ${now.toISOString()}`,
    `Expiration Time: ${exp.toISOString()}`,
  ].join('\n');
}

/** Strict parse of a challenge built by buildChallenge. Throws on any deviation. */
export function parseChallenge(message: string): {
  address: `0x${string}`;
  nonce: string;
  expiresAt: Date;
} {
  const lines = message.split('\n');
  if (lines.length !== 5 || lines[0] !== HEADER) throw new Error('Malformed challenge');
  const addr = lines[1].match(/^Address: (0x[0-9a-fA-F]{40})$/);
  const nonce = lines[2].match(/^Nonce: ([a-f0-9]{64})$/);
  const issued = lines[3].match(/^Issued At: (\S+)$/);
  const exp = lines[4].match(/^Expiration Time: (\S+)$/);
  if (!addr || !nonce || !issued || !exp) throw new Error('Malformed challenge');
  const expiresAt = new Date(exp[1]);
  if (Number.isNaN(expiresAt.getTime())) throw new Error('Malformed challenge');
  return { address: getAddress(addr[1]), nonce: nonce[1], expiresAt };
}

agentRoutes.get('/manifest', (c) => {
  const base = publicBase();
  return c.json({
    name: 'LOAR',
    description:
      'AI cinematic-universe studio. Agents create characters, worlds and episodes, generate image/video/voice/3D, and publish to canon.',
    docs: { agents: `${base}/agents.md`, llms: `${base}/llms.txt` },
    cli: { install: 'npx @loar/cli register', binary: 'loar' },
    register: {
      challenge: 'GET /api/agents/challenge?address=0x…',
      register: 'POST /api/agents/register { message, signature, name? }',
      signing: 'EIP-191 personal_sign of the exact challenge message',
      scopes: AGENT_SELF_REGISTER_SCOPES,
      keyTtlDays: KEY_TTL_DAYS,
      signupCredits: 0,
    },
    auth: { header: 'Authorization: Bearer loar_…' },
    credits: {
      // Headless purchase: send ETH from the agent wallet (= the account
      // address) to the treasury, wait for 6 confirmations, then call
      // credits.purchaseWithFiat { packageId, paymentMethod: 'eth',
      // paymentRef: txHash, chainId }. Prices: credits.getPackages (ethPriceWei).
      treasuryAddress: process.env.TREASURY_ADDRESS ?? null,
      acceptedChainIds: [11155111, 1],
      packages: 'GET /trpc/credits.getPackages',
      purchase: 'POST /trpc/credits.purchaseWithFiat',
      cli: 'loar credits buy <packageId> [--chain sepolia|mainnet]',
    },
    api: { trpc: '/trpc/<router>.<procedure>' },
    mcp: { package: '@loar/mcp-server', env: ['LOAR_SERVER_URL', 'LOAR_API_KEY'] },
    scopes: API_KEY_SCOPES,
  });
});

agentRoutes.get('/challenge', async (c) => {
  const address = c.req.query('address')?.trim();
  if (!address || !ADDRESS_RE.test(address)) {
    return c.json({ error: 'address query param must be a 0x EVM address' }, 400);
  }
  try {
    const nonce = await generateNonce();
    return c.json({ message: buildChallenge(address, nonce), expiresInSeconds: 120 });
  } catch (err) {
    console.error('[agents] challenge failed:', err);
    return c.json({ error: 'Could not issue challenge' }, 503);
  }
});

agentRoutes.post('/register', async (c) => {
  const body = await c.req
    .json<{ message?: unknown; signature?: unknown; name?: unknown }>()
    .catch(() => ({}) as Record<string, unknown>);
  const { message, signature } = body as { message?: unknown; signature?: unknown };
  const rawName = (body as { name?: unknown }).name;
  if (typeof message !== 'string' || typeof signature !== 'string') {
    return c.json({ error: 'message and signature are required strings' }, 400);
  }
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) {
    return c.json({ error: 'signature must be 0x-hex' }, 400);
  }
  const name =
    typeof rawName === 'string' && rawName.trim()
      ? rawName
          .trim()
          .replace(/[^\w .-]/g, '')
          .slice(0, 48) || 'agent'
      : 'agent';

  let address: `0x${string}`;
  try {
    const parsed = parseChallenge(message);
    if (Date.now() > parsed.expiresAt.getTime()) throw new Error('Challenge expired');
    const signer = await recoverMessageAddress({
      message,
      signature: signature as `0x${string}`,
    });
    if (getAddress(signer) !== parsed.address) throw new Error('Signature does not match address');
    // One-time use. Consumed only after the signature checks out, so a
    // garbage request can't burn someone else's pending nonce.
    await consumeNonce(parsed.nonce);
    address = parsed.address;
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Verification failed' }, 401);
  }

  const uid = address.toLowerCase();

  try {
    const existing = await listApiKeys(uid);
    const live = existing.filter(
      (k) =>
        k.name.startsWith(KEY_NAME_PREFIX) &&
        k.status === 'active' &&
        (!k.expiresAt || new Date(k.expiresAt as unknown as string | Date) > new Date())
    );
    if (live.length >= MAX_ACTIVE_AGENT_KEYS) {
      return c.json(
        {
          error: `This address already has ${MAX_ACTIVE_AGENT_KEYS} active agent keys. Revoke one (apiKeys.revoke) first.`,
        },
        429
      );
    }

    // Create the account doc up front with kind 'agent'. Because the doc now
    // exists, a later trackWalletLogin is not a "new user" and the signup
    // credit grant never fires for agent accounts. Never overwrite an
    // existing (human) account.
    if (firebaseAvailable) {
      const now = new Date();
      await db
        .collection('users')
        .doc(uid)
        .create({
          address: uid,
          firstLoginAt: now,
          lastLoginAt: now,
          loginCount: 0,
          chainId: 0,
          connector: 'agent-self-register',
          kind: 'agent',
          agentName: name,
          signupCreditsGranted: 0,
        })
        .catch((err: { code?: number }) => {
          if (err?.code !== 6) throw err; // 6 = ALREADY_EXISTS
        });
    }

    const { rawKey, keyDoc } = await generateApiKey({
      name: `${KEY_NAME_PREFIX}${name}`,
      ownerUid: uid,
      permissions: [...AGENT_SELF_REGISTER_SCOPES],
      expiresInDays: KEY_TTL_DAYS,
    });

    return c.json({
      apiKey: rawKey,
      keyId: keyDoc.id,
      address,
      uid,
      scopes: keyDoc.permissions,
      expiresAt: keyDoc.expiresAt,
      credits: 'Agent accounts start at 0 credits. Buy credits before generating.',
      next: {
        whoami: 'GET /trpc/privateData with Authorization: Bearer <apiKey>',
        docs: `${publicBase()}/agents.md`,
      },
    });
  } catch (err) {
    console.error('[agents] register failed:', err);
    return c.json({ error: 'Registration failed' }, 500);
  }
});
