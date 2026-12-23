/**
 * Hosted MCP SIWE uses mcp.loar.fun as the domain and a schemed URI.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifySiweSignature } from '../lib/siwe';
import { privateKeyToAccount } from 'viem/accounts';

const account = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
);
const ADDRESS = account.address;

function message(uri: string) {
  return [
    'mcp.loar.fun wants you to sign in with your Ethereum account:',
    ADDRESS,
    '',
    'Authorize MCP session',
    '',
    `URI: ${uri}`,
    'Version: 1',
    'Chain ID: 11155111',
    `Nonce: ${'a'.repeat(64)}`,
    `Issued At: ${new Date().toISOString()}`,
    `Expiration Time: ${new Date(Date.now() + 60_000).toISOString()}`,
  ].join('\n');
}

describe('SIWE defaults for hosted MCP', () => {
  it('rejects a URI without a scheme', async () => {
    const msg = message('mcp.loar.fun');
    const signature = await account.signMessage({ message: msg });
    await expect(verifySiweSignature(msg, signature)).rejects.toThrow(/invalid URI/i);
  });

  it('does not reject mcp.loar.fun as a disallowed domain or URI host', async () => {
    const msg = message('https://mcp.loar.fun');
    const signature = await account.signMessage({ message: msg });
    await expect(verifySiweSignature(msg, signature)).rejects.toThrow(/nonce/i);
  });
});

describe('hosted MCP domain with an explicit SIWE_ALLOWED_DOMAINS (PR #79 follow-up)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('still allows mcp.loar.fun in production when the env list omits it', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SIWE_ALLOWED_DOMAINS', 'loar.fun');
    vi.resetModules();
    const siwe = await import('../lib/siwe');
    const msg = message('https://mcp.loar.fun');
    const signature = await account.signMessage({ message: msg });
    // Gets past the domain + URI host checks; fails only on the (fake) nonce.
    await expect(siwe.verifySiweSignature(msg, signature)).rejects.toThrow(/nonce/i);
  });

  it('still rejects an unlisted domain', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SIWE_ALLOWED_DOMAINS', 'loar.fun');
    vi.resetModules();
    const siwe = await import('../lib/siwe');
    const msg = message('https://evil.example').replace(
      'mcp.loar.fun wants you',
      'evil.example wants you'
    );
    const signature = await account.signMessage({ message: msg });
    await expect(siwe.verifySiweSignature(msg, signature)).rejects.toThrow(/domain/i);
  });

  it('a production list of only the MCP domain is still refused', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SIWE_ALLOWED_DOMAINS', 'localhost');
    vi.resetModules();
    await expect(import('../lib/siwe')).rejects.toThrow(/SIWE_ALLOWED_DOMAINS/);
  });
});
