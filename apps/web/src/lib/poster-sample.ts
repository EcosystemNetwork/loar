/**
 * A model-viewer capture of an empty stage is a smooth blue studio gradient
 * (the neutral environment) with almost no local contrast. Real model
 * thumbnails have a wide luminance range. Reject the former so Discover
 * cards don't fill with flat blue rectangles.
 */
export function isFlatColorSample(pixels: Uint8ClampedArray): boolean {
  if (pixels.length < 16) return true;
  let minL = 255;
  let maxL = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let n = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i] ?? 0;
    const g = pixels[i + 1] ?? 0;
    const b = pixels[i + 2] ?? 0;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
    sumR += r;
    sumG += g;
    sumB += b;
    n++;
  }
  if (n === 0) return true;
  const range = maxL - minL;
  const avgR = sumR / n;
  const avgG = sumG / n;
  const avgB = sumB / n;
  const blueDominant = avgB > avgR + 15 && avgB > avgG + 10;
  return range < 28 || (blueDominant && range < 90);
}
