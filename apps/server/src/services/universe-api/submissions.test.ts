import { describe, expect, it } from 'vitest';
import {
  checkFetchableUrl,
  findReplay,
  idempotentSubmissionId,
  isReplay,
  requestFingerprint,
  serializeMetadata,
  type SubmitInput,
} from './submissions';
import { reasonOf } from './errors';

const glb = 'https://cdn.example/wren.glb';

function fake(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fn, calls };
}

async function reasonFor(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    return reasonOf(err);
  }
  return 'no error';
}

describe('checkFetchableUrl', () => {
  it('accepts a reachable GLB', async () => {
    const { fn, calls } = fake([
      new Response(null, {
        status: 200,
        headers: { 'content-type': 'model/gltf-binary', 'content-length': '4800000' },
      }),
    ]);
    await expect(checkFetchableUrl(glb, 'model', fn)).resolves.toBeUndefined();
    expect(calls[0].init.method).toBe('HEAD');
  });

  it('falls back to a one-byte GET when HEAD is refused, and reads the size from Content-Range', async () => {
    const { fn, calls } = fake([
      new Response(null, { status: 405 }),
      new Response('x', {
        status: 206,
        headers: { 'content-range': 'bytes 0-0/209715200', 'content-length': '1' },
      }),
    ]);
    expect(await reasonFor(checkFetchableUrl(glb, 'model', fn))).toBe('FILE_TOO_LARGE');
    expect(calls[1].init.method).toBe('GET');
  });

  it('names an unreachable url', async () => {
    expect(
      await reasonFor(
        checkFetchableUrl(glb, 'model', fake([new Response(null, { status: 404 })]).fn)
      )
    ).toBe('URL_NOT_FETCHABLE');
    expect(
      await reasonFor(checkFetchableUrl(glb, 'model', fake([new Error('fetch failed')]).fn))
    ).toBe('URL_NOT_FETCHABLE');
  });

  it('refuses a redirect', async () => {
    const { fn } = fake([new TypeError('unexpected redirect')]);
    await expect(checkFetchableUrl(glb, 'model', fn)).rejects.toThrow(/redirects/);
  });

  it('refuses a web page posing as a model', async () => {
    const { fn } = fake([
      new Response(null, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    ]);
    expect(await reasonFor(checkFetchableUrl(glb, 'model', fn))).toBe('UNSUPPORTED_FORMAT');
  });

  it('accepts octet-stream and a missing content type', async () => {
    const cases: Array<Record<string, string>> = [
      { 'content-type': 'application/octet-stream' },
      {},
    ];
    for (const headers of cases) {
      const { fn } = fake([new Response(null, { status: 200, headers })]);
      await expect(checkFetchableUrl(glb, 'model', fn)).resolves.toBeUndefined();
    }
  });
});

describe('idempotency helpers', () => {
  const input: SubmitInput = {
    kind: 'model',
    entityId: 'ent_wren',
    url: glb,
    title: 'Wren fit-check GLB',
    rights: 'original',
    metadata: { fitCheck: { pass: true, tries: 1 } },
  };

  it('scopes the id to universe and submitter', () => {
    const a = idempotentSubmissionId('u1', '0xAbC', 'k');
    expect(a).toMatch(/^idem_[0-9a-f]{40}$/);
    expect(idempotentSubmissionId('u1', '0xabc', 'k')).toBe(a);
    expect(idempotentSubmissionId('u2', '0xabc', 'k')).not.toBe(a);
    expect(idempotentSubmissionId('u1', '0xdef', 'k')).not.toBe(a);
  });

  it('fingerprints the request, not the key or the field order', () => {
    const fp = requestFingerprint(input);
    expect(requestFingerprint({ ...input, idempotencyKey: 'x' })).toBe(fp);
    expect(
      requestFingerprint({
        rights: 'original',
        metadata: { fitCheck: { tries: 1, pass: true } },
        title: input.title,
        url: glb,
        entityId: 'ent_wren',
        kind: 'model',
      })
    ).toBe(fp);
    expect(requestFingerprint({ ...input, title: 'Other' })).not.toBe(fp);
  });

  it('replays a match and refuses a mismatch', async () => {
    const stored = {
      universeId: 'u1',
      submitter: '0xabc',
      kind: 'model',
      title: input.title,
      rights: 'original',
      status: 'pending',
      requestFingerprint: requestFingerprint(input),
    };
    const ref = { get: async () => ({ exists: true, id: 'idem_1', data: () => stored }) };
    const replay = await findReplay(ref, requestFingerprint(input));
    expect(replay).toMatchObject({ id: 'idem_1', status: 'pending' });
    expect(isReplay(replay)).toBe(true);
    expect(JSON.parse(JSON.stringify(replay))).not.toHaveProperty('replayed');
    expect(await reasonFor(findReplay(ref, 'other'))).toBe('IDEMPOTENCY_KEY_REUSED');

    const empty = { get: async () => ({ exists: false, id: 'x', data: () => undefined }) };
    expect(await findReplay(empty, 'any')).toBeNull();
  });
});

describe('serializeMetadata', () => {
  it('stores JSON text, nested arrays included, and skips empty', () => {
    expect(serializeMetadata(undefined)).toBeNull();
    expect(serializeMetadata({})).toBeNull();
    expect(JSON.parse(serializeMetadata({ grid: [[1, 2]] })!)).toEqual({ grid: [[1, 2]] });
  });

  it('caps the size', () => {
    expect(() => serializeMetadata({ big: 'x'.repeat(17 * 1024) })).toThrow(/16KB/);
  });
});
