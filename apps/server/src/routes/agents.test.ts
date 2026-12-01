import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// Firestore off → siwe uses its in-memory nonce store; apiKeys mocked.
vi.mock('../lib/firebase', () => ({ db: null, firebaseAvailable: false }));

const minted: Array<{ ownerUid: string; permissions: string[]; name: string }> = [];
let existingKeys: Array<{ name: string; status: string; expiresAt: Date | null }> = [];

vi.mock('../lib/apiKeys', async (orig) => {
  const real = await orig<typeof import('../lib/apiKeys')>();
  return {
    ...real,
    listApiKeys: vi.fn(async () => existingKeys),
    generateApiKey: vi.fn(async (p: { ownerUid: string; permissions: string[]; name: string }) => {
      minted.push(p);
      return {
        rawKey: 'loar_global_test',
        keyDoc: { id: 'k1', permissions: p.permissions, expiresAt: null },
      };
    }),
  };
});

const { agentRoutes, buildChallenge, parseChallenge } = await import('./agents');
const { AGENT_SELF_REGISTER_SCOPES } = await import('../lib/apiKeys');

async function challengeFor(address: string) {
  const res = await agentRoutes.request(`/challenge?address=${address}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { message: string }).message;
}

function register(body: unknown) {
  return agentRoutes.request('/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('agent self-registration', () => {
  beforeEach(() => {
    minted.length = 0;
    existingKeys = [];
  });

  it('round-trips the challenge format', () => {
    const acct = privateKeyToAccount(generatePrivateKey());
    const msg = buildChallenge(acct.address, 'a'.repeat(64));
    expect(parseChallenge(msg).address).toBe(acct.address);
    expect(() => parseChallenge(msg + '\nextra')).toThrow();
    expect(() => parseChallenge(msg.replace('loar.fun', 'evil.com'))).toThrow();
  });

  it('mints a scoped key for a valid signature, once per nonce', async () => {
    const acct = privateKeyToAccount(generatePrivateKey());
    const message = await challengeFor(acct.address);
    const signature = await acct.signMessage({ message });

    const res = await register({ message, signature, name: 'showrunner' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { apiKey: string; uid: string };
    expect(json.apiKey).toBe('loar_global_test');
    expect(json.uid).toBe(acct.address.toLowerCase());
    expect(minted[0].permissions).toEqual(AGENT_SELF_REGISTER_SCOPES);
    expect(minted[0].permissions).not.toContain('mcp_server');
    expect(minted[0].permissions).not.toContain('payments.arc');

    // Replay of the same signed challenge is rejected (nonce consumed).
    const replay = await register({ message, signature });
    expect(replay.status).toBe(401);
  });

  it('rejects a signature from a different key', async () => {
    const victim = privateKeyToAccount(generatePrivateKey());
    const attacker = privateKeyToAccount(generatePrivateKey());
    const message = await challengeFor(victim.address);
    const signature = await attacker.signMessage({ message });
    const res = await register({ message, signature });
    expect(res.status).toBe(401);
    expect(minted).toHaveLength(0);
  });

  it('caps active agent keys per address', async () => {
    existingKeys = Array.from({ length: 5 }, () => ({
      name: 'agent-self:x',
      status: 'active',
      expiresAt: null,
    }));
    const acct = privateKeyToAccount(generatePrivateKey());
    const message = await challengeFor(acct.address);
    const res = await register({ message, signature: await acct.signMessage({ message }) });
    expect(res.status).toBe(429);
    expect(minted).toHaveLength(0);
  });

  it('manifest advertises the headless credit purchase path', async () => {
    process.env.TREASURY_ADDRESS = '0x000000000000000000000000000000000000bEEF';
    const m = (await (await agentRoutes.request('/manifest')).json()) as {
      credits: { treasuryAddress: string; acceptedChainIds: number[] };
      register: { signupCredits: number };
    };
    expect(m.credits.treasuryAddress).toBe('0x000000000000000000000000000000000000bEEF');
    expect(m.credits.acceptedChainIds).toContain(11155111);
    expect(m.register.signupCredits).toBe(0);
    delete process.env.TREASURY_ADDRESS;
  });

  it('rejects bad input', async () => {
    expect((await agentRoutes.request('/challenge?address=nope')).status).toBe(400);
    expect((await register({ message: 1 })).status).toBe(400);
  });
});
