/**
 * Contract test: the @loar/cli client code against the real server code.
 *   - `loar register` ↔ /api/agents/{challenge,register}
 *   - CLI x402 payment header ↔ server x402 verifier (EIP-3009 signature)
 * No network: fetch is routed into the Hono app, the USDC domain is stubbed.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

vi.mock('../lib/firebase', () => ({ db: null, firebaseAvailable: false }));
vi.mock('../lib/apiKeys', async (orig) => {
  const real = await orig<typeof import('../lib/apiKeys')>();
  return {
    ...real,
    listApiKeys: vi.fn(async () => []),
    generateApiKey: vi.fn(async (p: { permissions: string[] }) => ({
      rawKey: 'loar_global_contract',
      keyDoc: { id: 'k', permissions: p.permissions, expiresAt: null },
    })),
  };
});
vi.mock('../lib/arc', async (orig) => {
  const real = await orig<typeof import('../lib/arc')>();
  return {
    ...real,
    usdcDomain: vi.fn(async () => ({
      name: 'USDC',
      version: '2',
      chainId: real.ARC_TESTNET_ID,
      verifyingContract: real.ARC_USDC,
    })),
    isAuthorizationUsed: vi.fn(async () => false),
  };
});

const { agentRoutes } = await import('../routes/agents');
const x402 = await import('../lib/x402');
// The CLI lives outside this package's tsc project (rootDir = apps/server),
// so a literal import path would make `tsc -b` pull CLI sources in and fail
// with TS6059/TS6307. Load it through a runtime path and type the surface
// this test uses locally; vitest resolves it like any other import.
type CliRegister = {
  register(opts: { name?: string; serverUrl?: string }): Promise<{
    cfg: { apiKey?: string; address?: string; privateKey?: `0x${string}` };
    path: string;
    generatedKey: boolean;
  }>;
};
type CliX402 = {
  buildPaymentHeader(
    account: ReturnType<typeof privateKeyToAccount>,
    req: Awaited<ReturnType<typeof x402.buildPaymentRequired>>['accepts'][number],
    maxAmountRaw: bigint
  ): Promise<string>;
};
const cliModule = (name: string) => new URL(`../../../cli/src/${name}.ts`, import.meta.url).href;
const cliRegister: CliRegister = await import(/* @vite-ignore */ cliModule('register'));
const cliX402: CliX402 = await import(/* @vite-ignore */ cliModule('x402'));

describe('CLI ↔ server contract', () => {
  beforeAll(() => {
    process.env.LOAR_CONFIG = join(mkdtempSync(join(tmpdir(), 'loar-cli-')), 'config.json');
    process.env.LOAR_SERVER_URL = 'http://loar.test';
    delete process.env.LOAR_API_KEY;
    delete process.env.LOAR_AGENT_PRIVATE_KEY;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (!u.pathname.startsWith('/api/agents')) throw new Error(`unexpected fetch ${url}`);
      return agentRoutes.request(u.pathname.replace('/api/agents', '') + u.search, init);
    });
  });

  it('loar register signs the server challenge and stores a scoped key', async () => {
    const r = await cliRegister.register({ name: 'contract-bot' });
    expect(r.generatedKey).toBe(true);
    expect(r.cfg.apiKey).toBe('loar_global_contract');
    expect(r.cfg.address).toBe(privateKeyToAccount(r.cfg.privateKey!).address);
  });

  it('CLI-signed x402 payment verifies on the server, tampering does not', async () => {
    const payer = privateKeyToAccount(generatePrivateKey());
    const payTo = '0x000000000000000000000000000000000000dEaD';
    const offer = await x402.buildPaymentRequired({
      amountUsdc: '0.01',
      payTo,
      resource: '/api/x402/echo',
    });
    const req = offer.accepts[0];

    const header = await cliX402.buildPaymentHeader(payer, req, 50_000n);
    const parsed = x402.parsePaymentHeader(header)!;
    expect(await x402.verifyPayment(parsed, { payTo, amountUsdc: '0.01' })).toEqual({
      isValid: true,
      payer: payer.address,
    });

    parsed.payload.authorization.value = '1';
    const bad = await x402.verifyPayment(parsed, { payTo, amountUsdc: '0.01' });
    expect(bad.isValid).toBe(false);
  });

  it('CLI refuses to pay above its spend cap', async () => {
    const payer = privateKeyToAccount(generatePrivateKey());
    const offer = await x402.buildPaymentRequired({
      amountUsdc: '5',
      payTo: '0x000000000000000000000000000000000000dEaD',
      resource: '/x',
    });
    await expect(cliX402.buildPaymentHeader(payer, offer.accepts[0], 50_000n)).rejects.toThrow(
      /spend cap/
    );
  });
});
