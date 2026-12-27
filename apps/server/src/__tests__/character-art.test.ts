/** characterArt.generate: who may draw, what is sent to fal, and what is saved. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
const OWNER = '0x1111111111111111111111111111111111111111';
const STRANGER = '0x2222222222222222222222222222222222222222';
const h = vi.hoisted(() => ({
  key: 'fal-key' as string | undefined,
  imageToImage: vi.fn(),
  generateImage: vi.fn(),
  publish: vi.fn(),
}));
vi.mock('../lib/safe-admin', async (orig) => ({
  ...(await orig<typeof import('../lib/safe-admin')>()),
  isUniverseAdmin: async () => false,
}));
vi.mock('../lib/byok', async (orig) => ({
  ...(await orig<typeof import('../lib/byok')>()),
  resolveProviderKey: async () => h.key,
}));
vi.mock('../lib/gallery-publish', () => ({ publishToGallery: h.publish }));
vi.mock('../services/fal', () => ({
  falService: { imageToImage: h.imageToImage, generateImage: h.generateImage },
}));
vi.mock('../services/quest-tracker', () => ({ trackQuests: vi.fn() }));
// The real reserve/cancel are covered by the credits suite.
vi.mock('../services/credits', async (orig) => ({
  ...(await orig<typeof import('../services/credits')>()),
  withReservation: async (_input: unknown, fn: (id: string) => Promise<{ result: unknown }>) =>
    (await fn('byok_test')).result,
}));

import { router } from '../lib/trpc';
import { characterArtRouter } from '../routers/generation/character-art.routes';
import { buildCharacterArtPrompt } from '../services/character-art';

const as = (address: string) =>
  router({ characterArt: characterArtRouter }).createCaller({
    user: { uid: address, address, email: 't@example.com' },
    clientIp: '127.0.0.1',
  } as never).characterArt;

const COVER = 'https://img.example/vex.png';
function seed(over: Record<string, unknown> = {}) {
  mem.store.set('entities/vex', {
    id: 'vex',
    name: 'Captain Vex',
    kind: 'person',
    description: 'A one-eyed pilot',
    universeAddress: null,
    imageUrl: COVER,
    creator: OWNER,
    metadata: {},
    ...over,
  });
}
const attachments = () =>
  [...mem.store].filter(([k]) => k.startsWith('mediaAttachments/')).map(([, v]) => v);

beforeEach(() => {
  vi.clearAllMocks();
  mem.store.clear();
  h.key = 'fal-key';
  const done = { id: 'r', status: 'completed', images: [{ url: 'https://img.example/new.png' }] };
  h.imageToImage.mockResolvedValue(done);
  h.generateImage.mockResolvedValue(done);
});

describe('characterArt.generate', () => {
  it('draws sheets from the cover and attaches them without publishing', async () => {
    seed();
    const r = await as(OWNER).generate({ entityId: 'vex', kind: 'turnaround' });
    expect(h.imageToImage).toHaveBeenCalledWith(
      expect.objectContaining({ imageUrls: [COVER], imageSize: 'landscape_16_9' })
    );
    expect(attachments()).toEqual([
      expect.objectContaining({ targetId: 'vex', category: 'image', subCategory: 'turnaround' }),
    ]);
    expect(r.becameCover).toBe(false);
    expect(mem.store.get('entities/vex').imageUrl).toBe(COVER);
    expect(h.publish).not.toHaveBeenCalled();
  });

  it('makes the first picture the cover, so the 3D studio can use it', async () => {
    seed({ imageUrl: null });
    const r = await as(OWNER).generate({ entityId: 'vex', kind: 'full_body' });
    expect(h.generateImage).toHaveBeenCalledOnce();
    expect(r.becameCover).toBe(true);
    expect(mem.store.get('entities/vex').imageUrl).toBe('https://img.example/new.png');
  });

  it('ignores the cover only when asked to start from scratch', async () => {
    seed();
    await as(OWNER).generate({ entityId: 'vex', kind: 'portrait' });
    expect(h.imageToImage).toHaveBeenCalledOnce();
    await as(OWNER).generate({ entityId: 'vex', kind: 'portrait', fromScratch: true });
    expect(h.generateImage).toHaveBeenCalledOnce();
  });

  it('refuses a sheet when there is no cover', async () => {
    seed({ imageUrl: null });
    await expect(as(OWNER).generate({ entityId: 'vex', kind: 'outfit' })).rejects.toThrow(
      /needs cover art/
    );
    expect(h.imageToImage).not.toHaveBeenCalled();
  });

  it('refuses strangers and non-character entities', async () => {
    seed();
    await expect(
      as(STRANGER).generate({ entityId: 'vex', kind: 'portrait' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    seed({ kind: 'place' });
    await expect(as(OWNER).generate({ entityId: 'vex', kind: 'portrait' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(h.imageToImage).not.toHaveBeenCalled();
  });

  it('asks for a key when there is none, and saves nothing when fal fails', async () => {
    seed();
    h.key = undefined;
    await expect(as(OWNER).generate({ entityId: 'vex', kind: 'portrait' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      cause: { provider: 'fal' },
    });
    h.key = 'fal-key';
    h.imageToImage.mockResolvedValue({ id: 'r', status: 'failed', error: 'quota exceeded' });
    await expect(as(OWNER).generate({ entityId: 'vex', kind: 'portrait' })).rejects.toThrow(
      'quota exceeded'
    );
    expect(attachments()).toEqual([]);
  });
});

describe('buildCharacterArtPrompt', () => {
  const base = { name: 'Vex', style: 'match', hasReference: true } as const;
  it('lets an outfit change the clothes but nothing else', () => {
    expect(buildCharacterArtPrompt({ ...base, kind: 'outfit' })).toMatch(/change only the clothes/);
    expect(buildCharacterArtPrompt({ ...base, kind: 'turnaround' })).toMatch(/clothes and colors/);
  });
  it('uses a chosen style instead of the reference style', () => {
    const p = buildCharacterArtPrompt({ ...base, kind: 'portrait', style: 'anime' });
    expect(p).toMatch(/anime style/);
    expect(p).not.toMatch(/Match the art style/);
  });
});
