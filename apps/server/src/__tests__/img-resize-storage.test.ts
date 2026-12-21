import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

const BUCKET = 'loar-test.firebasestorage.app';
const HASH = 'ab'.repeat(32);
const object = (token = 'tok', bucket = BUCKET, key = `objects%2Fab%2F${HASH}`) =>
  `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${key}?alt=media${token ? `&token=${token}` : ''}`;

describe('img resize: own Firebase Storage objects', () => {
  const fetchMock = vi.fn();
  const diskWrite = vi.fn();
  let get: (url: string, w?: number) => Promise<Response>;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('FIREBASE_STORAGE_BUCKET', BUCKET);
    vi.doMock('node:fs', () => ({
      promises: {
        mkdir: vi.fn().mockResolvedValue(undefined),
        readFile: vi.fn().mockRejectedValue(new Error('miss')),
        writeFile: diskWrite,
        rename: vi.fn(),
      },
    }));
    const png = await sharp({
      create: { width: 1024, height: 1280, channels: 3, background: '#f80' },
    })
      .png()
      .toBuffer();
    fetchMock.mockReset().mockImplementation(async () => new Response(new Uint8Array(png)));
    diskWrite.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    const { imgResizeRoutes } = await import('../routes/img-resize');
    get = async (url, w = 320) =>
      imgResizeRoutes.request(`/?url=${encodeURIComponent(url)}&w=${w}&format=webp`);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.doUnmock('node:fs');
  });

  it('resizes, and keeps the result out of shared caches and off disk', async () => {
    const res = await get(object());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(320);
    expect(diskWrite).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
  });

  it('serves repeats from memory only to callers with the same token', async () => {
    await get(object());
    expect((await get(object())).headers.get('x-img-cache')).toBe('hit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    expect((await get(object('wrong'))).status).toBe(502);
  });

  it('re-reads the original after an hour, so deleted objects stop serving', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await get(object());
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect((await get(object())).status).toBe(502);
  });

  it.each([
    ['no token', object('')],
    ['another bucket', object('tok', 'someone-else.appspot.com')],
    ['a key outside objects/', object('tok', BUCKET, 'private%2Fsecrets.png')],
    ['path traversal', object('tok', BUCKET, '..%2F..%2Fx')],
    ['a lookalike host', object().replace('googleapis.com', 'googleapis.com.evil.test')],
    ['plain http', object().replace('https:', 'http:')],
  ])('refuses %s', async (_name, url) => {
    expect((await get(url)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
