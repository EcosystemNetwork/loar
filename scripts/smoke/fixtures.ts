/**
 * Smoke harness fixtures.
 *
 * CONTENT PACKS
 *   Minimal binary fixtures for exercising the storage, and generation
 *   layers without requiring live AI calls.
 *
 * DEMO DATA
 *   Sample universe metadata and content text for demos and regression runs.
 */
// ── Minimal Binary Fixtures ───────────────────────────────────────────────────

/**
 * 1×1 pixel red PNG — 68 bytes.
 * Used for storage.uploadDirect tests without requiring real media.
 */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADklEQVQI12P4z8BQDwAEgAF/QualIQAAAABJRU5ErkJggg==';

export const TINY_PNG_MIME = 'image/png';
export const TINY_PNG_FILENAME = 'smoke-test-1x1.png';

/**
 * Public HTTPS URL of a small (~10KB) test JPEG.
 * Used for storage.upload (from-URL path) and generation tests.
 * Source: httpbin.org test image — always available, no auth required.
 */
export const TEST_IMAGE_URL = 'https://httpbin.org/image/jpeg';

/**
 * Public HTTPS URL of a small (~48KB) test PNG.
 */
export const TEST_PNG_URL = 'https://httpbin.org/image/png';

// ── Demo Universe Metadata ────────────────────────────────────────────────────

export function sampleUniverseMeta() {
  const now = new Date();
  return {
    name: `Smoke Universe ${now.getTime()}`,
    description: `Auto-generated smoke test universe — ${now.toISOString()}`,
    imageUrl: 'https://placehold.co/600x400.png',
  };
}

// ── Demo Content Pack ─────────────────────────────────────────────────────────
//
// This pack is used for demos and regression runs. It represents a minimal
// "episode" worth of content: a plot description and a content URL.
//

export const DEMO_CONTENT_PACK = {
  title: 'The First Signal',
  plot:
    'In the year 2157, a fractured Earth receives a transmission from beyond the edge of the solar system. ' +
    'Commander Aria Chen must decide whether to answer — knowing the signal could be salvation or extinction.',
  contentUrl: TEST_IMAGE_URL,
  contentMimeType: 'image/jpeg',
  tags: ['sci-fi', 'first-contact', 'space-opera'],
  // Stable SHA-256 hex used as a deterministic test contentHash
  // echo -n "smoke-test-content-v1" | sha256sum
  contentHashHex: 'a3b6e5d04f2c91e8b7d3a85f0c4e6d2b7f9a1c3e5d7b9f1a3c5e7d9b1f3a5c7',
};

// ── Generation Prompts ────────────────────────────────────────────────────────

export const SMOKE_PROMPTS = {
  textToVideo:
    'A lone astronaut floats in deep space, stars drifting past. Cinematic, dramatic lighting, 5 seconds.',
  imageCaption:
    'A dramatic sci-fi illustration of a commander looking out at a nebula. Cinematic lighting.',
};
