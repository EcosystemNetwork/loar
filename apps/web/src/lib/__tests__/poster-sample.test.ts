import { describe, expect, it } from 'vitest';
import { isFlatColorSample } from '../poster-sample';

function fill(r: number, g: number, b: number, n = 64): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

describe('isFlatColorSample', () => {
  it('rejects a smooth blue studio gradient', () => {
    const pixels = new Uint8ClampedArray(32 * 4);
    for (let i = 0; i < 32; i++) {
      const t = i / 31;
      pixels[i * 4] = 8 + t * 20;
      pixels[i * 4 + 1] = 28 + t * 40;
      pixels[i * 4 + 2] = 70 + t * 80;
      pixels[i * 4 + 3] = 255;
    }
    expect(isFlatColorSample(pixels)).toBe(true);
  });

  it('keeps a high-contrast model render', () => {
    const pixels = fill(20, 20, 24);
    pixels[0] = 240;
    pixels[1] = 230;
    pixels[2] = 210;
    pixels[16] = 20;
    pixels[17] = 180;
    pixels[18] = 90;
    expect(isFlatColorSample(pixels)).toBe(false);
  });
});
