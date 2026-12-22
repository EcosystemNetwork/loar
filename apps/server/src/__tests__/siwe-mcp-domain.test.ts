/**
 * Hosted MCP SIWE uses mcp.loar.fun as the domain and a schemed URI.
 */
import { describe, expect, it } from 'vitest';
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
