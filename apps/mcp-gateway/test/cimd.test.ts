import { describe, expect, it } from 'vitest';
import { fetchClientMetadata } from '../src/cimd';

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

  it('refuses a redirect to another host', async () => {
    const result = await fetchClientMetadata('https://client.example/oauth.json', {
      fetchImpl: async () =>
        new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } }),
      lookupHost: async () => ['1.1.1.1'],
    });
    expect(result).toBeNull();
  });
});
