import { describe, expect, it } from 'vitest';
import { readCapped, resolveUploadType } from './uploads';

function stream(chunks: number[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(1));
      controller.close();
    },
  });
}

describe('resolveUploadType', () => {
  it('maps game and art formats to a stored type', () => {
    expect(resolveUploadType('ari-rigged.GLB')).toEqual({
      filename: 'ari-rigged.GLB',
      mimeType: 'model/gltf-binary',
    });
    expect(resolveUploadType('theme.ogg').mimeType).toBe('audio/ogg');
    expect(resolveUploadType('sheet.png').mimeType).toBe('image/png');
  });

  it('refuses missing names, paths, and other types', () => {
    expect(() => resolveUploadType(undefined)).toThrow(/filename/);
    expect(() => resolveUploadType('../etc/passwd.png')).toThrow(/plain file name/);
    expect(() => resolveUploadType('payload.exe')).toThrow(/Unsupported/);
    expect(() => resolveUploadType('page.html')).toThrow(/Unsupported/);
    expect(() => resolveUploadType('glb')).toThrow(/Unsupported/);
  });
});

describe('readCapped', () => {
  it('reads the whole body', async () => {
    const buf = await readCapped(stream([3, 4]), 7, 10);
    expect(buf.length).toBe(7);
  });

  it('refuses a declared length over the cap without reading', async () => {
    await expect(readCapped(stream([1]), 11, 10)).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('stops reading once the body passes the cap, whatever the header said', async () => {
    await expect(readCapped(stream([6, 6]), 5, 10)).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
    await expect(readCapped(stream([6, 6]), null, 10)).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('refuses an empty body', async () => {
    await expect(readCapped(stream([]), 0, 10)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(readCapped(null, null, 10)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
