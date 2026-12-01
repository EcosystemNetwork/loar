import { Readable } from 'node:stream';
import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import { readBody } from '../src/read-body';

function asRequest(chunks: Buffer[]): http.IncomingMessage {
  return Readable.from(chunks) as unknown as http.IncomingMessage;
}

describe('gateway readBody', () => {
  it('rejects a body over the cap', async () => {
    const req = asRequest([Buffer.alloc(64)]);
    await expect(readBody(req, 32, 1_000)).rejects.toThrow(/exceeds 32 bytes/);
  });

  it('returns a small body', async () => {
    const req = asRequest([Buffer.from('{"ok":true}')]);
    await expect(readBody(req, 1024, 1_000)).resolves.toBe('{"ok":true}');
  });
});
