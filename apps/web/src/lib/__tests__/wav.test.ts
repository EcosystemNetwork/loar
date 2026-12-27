import { describe, expect, it } from 'vitest';
import { encodeWav, replaceRange } from '../wav';

describe('wav helpers', () => {
  it('swaps a range, with a replacement of any length', () => {
    const src = Float32Array.from([1, 2, 3, 4, 5, 6]);
    const mid = Float32Array.from([9, 9, 9]);
    expect([...replaceRange(src, 2, 1, 2, mid)]).toEqual([1, 2, 9, 9, 9, 5, 6]);
    expect([...replaceRange(src, 2, 0, 1, mid)]).toEqual([9, 9, 9, 3, 4, 5, 6]);
  });

  it('writes a 16-bit mono WAV and clips loud samples', async () => {
    const view = new DataView(
      await new Response(encodeWav(Float32Array.from([0, 2, -2]), 48000)).arrayBuffer()
    );
    expect(view.byteLength).toBe(50);
    expect(view.getUint32(24, true)).toBe(48000);
    expect([44, 46, 48].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32768]);
  });
});
