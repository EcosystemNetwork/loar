import { describe, expect, it } from 'vitest';
import {
  fetchClientMetadata,
  isBlockedAddress,
  pinnedRequestOptions,
  readLimitedResponse,
} from '../src/cimd';

describe('client id metadata documents', () => {
  it('refuses a document whose host resolves to a loopback address', async () => {
    const result = await fetchClientMetadata('https://client.example/oauth.json', {
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
      lookupHost: async () => ['127.0.0.1'],
    });
    expect(result).toBeNull();
  });

  it('connects CIMD fetches to the address that was checked', () => {
    const options = pinnedRequestOptions(new URL('https://client.example/oauth.json'), '1.1.1.1');
    expect(options.host).toBe('1.1.1.1');
    expect(options.servername).toBe('client.example');
    expect(options.headers).toMatchObject({ Host: 'client.example' });
  });

  it('stops reading a metadata body once it passes 64KiB', async () => {
    const result = await fetchClientMetadata('https://client.example/oauth.json', {
      lookupHost: async () => ['1.1.1.1'],
      fetchImpl: async () => new Response('x'.repeat(80_000), { status: 200 }),
    });
    expect(result).toBeNull();
    const small = new Response(JSON.stringify({ redirect_uris: ['https://client.example/cb'] }), {
      status: 200,
    });
    await expect(
      readLimitedResponse(small, 65_536, new AbortController().signal)
    ).resolves.toContain('redirect_uris');
  });

  it('refuses a redirect to another host', async () => {
    const result = await fetchClientMetadata('https://client.example/oauth.json', {
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } }),
      lookupHost: async () => ['1.1.1.1'],
    });
    expect(result).toBeNull();
  });

  it('blocks private, reserved, and IPv4-mapped addresses', () => {
    for (const address of [
      '10.0.0.1',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '::',
      '::1',
      'fd00::1',
      'fe80::1',
      'febf::1',
      '::ffff:172.16.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    for (const address of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '::ffff:1.1.1.1']) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });

  it('refuses a host whose DNS answer is private before any fetch', async () => {
    let fetched = false;
    const result = await fetchClientMetadata('https://client.example/oauth.json', {
      lookupHost: async () => ['::ffff:10.0.0.5'],
      fetchImpl: async () => {
        fetched = true;
        return new Response('{}', { status: 200 });
      },
    });
    expect(result).toBeNull();
    expect(fetched).toBe(false);
  });
});
