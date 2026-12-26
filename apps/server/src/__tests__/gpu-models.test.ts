/** The server's shared-GPU models stay in step with the agent's catalog, and price sanely. */
import { afterEach, describe, expect, it } from 'vitest';
import {
  GPU_WORKFLOWS,
  IMAGE_SIZES,
  kindOfWorkflow,
  LOCAL_MODELS,
  offeredModels,
  orderParams,
  orderTerms,
  SHARED_MODELS,
  sharedOrderSchema,
  startingPriceMicros,
} from '../services/gpu-agent';

// Loaded by URL, as agent-cli-contract.test.ts does, so tsc keeps to this package.
const cli = new URL('../../../cli/src/gpu-models.ts', import.meta.url).href;
const { MODELS, buildModelGraph, fpsOf } = (await import(cli)) as any;

describe('shared-GPU models', () => {
  afterEach(() => {
    delete process.env.GPU_COMMUNITY_UNTESTED;
    delete process.env.GPU_COMMUNITY_PRICE_720P_USD;
  });

  it('matches the agent catalog: ids, kinds and tested flags', () => {
    // Engines outside ComfyUI (voice, storyboards) run only on the caller's own GPU.
    const shareable = MODELS.filter((m: any) => !m.engine);
    const agent = shareable.map((m: any) => ({ id: m.id, kind: m.kind, tested: m.tested }));
    const server = SHARED_MODELS.map((m) => ({ id: m.id, kind: m.kind, tested: m.tested }));
    expect(server).toEqual(agent);
    for (const m of SHARED_MODELS) expect(GPU_WORKFLOWS).toContain(m.id);
  });

  it('knows every own-GPU-only model the agent has, and never offers it shared', () => {
    const local = MODELS.filter((m: any) => m.engine).map((m: any) => ({ id: m.id, kind: m.kind }));
    expect(LOCAL_MODELS.map((m) => ({ id: m.id, kind: m.kind }))).toEqual(local);
    for (const m of LOCAL_MODELS) {
      expect(GPU_WORKFLOWS).toContain(m.id);
      expect(kindOfWorkflow(m.id)).toBe(m.kind);
      expect(SHARED_MODELS.map((s) => s.id)).not.toContain(m.id);
    }
  });

  it('builds a graph the agent accepts for every order the server can make', () => {
    const orders = [
      { kind: 'image', modelId: 'flux2-klein-4b', prompt: 'a fox', upscale: true },
      ...Object.keys(IMAGE_SIZES).map((aspectRatio) => ({
        kind: 'image',
        modelId: 'z-image-turbo',
        prompt: 'a fox',
        aspectRatio,
      })),
      ...['16:9', '9:16', '1:1'].map((aspectRatio) => ({
        kind: 'video',
        modelId: 'wan21-1.3b-t2v',
        prompt: 'a fox runs',
        aspectRatio,
      })),
      ...['480p', '720p'].map((resolution) => ({
        kind: 'video',
        modelId: 'wan22-5b-fast-t2v',
        prompt: 'a fox runs',
        resolution,
      })),
      { kind: 'music', modelId: 'ace-step-1.5', prompt: 'lofi', seconds: 240, lyrics: 'la la' },
      { kind: 'music', modelId: 'ace-step-1.5', prompt: 'lofi', seconds: 10 },
    ];
    for (const raw of orders) {
      const order = sharedOrderSchema.parse(raw);
      const params = orderParams(order, 42);
      expect(() => buildModelGraph(order.modelId, params), JSON.stringify(raw)).not.toThrow();
      if (order.kind === 'video') {
        expect(Math.abs((params as any).length / fpsOf(order.modelId) - 5)).toBeLessThan(0.3);
      }
    }
  });

  it('prices by model and size, and honours a valid override only', () => {
    const order = (o: object) => orderTerms(sharedOrderSchema.parse(o)).priceMicros;
    expect(order({ kind: 'image', modelId: 'flux2-klein-4b', prompt: 'a fox' })).toBe(3_000);
    expect(order({ kind: 'music', modelId: 'ace-step-1.5', prompt: 'lofi', seconds: 61 })).toBe(
      12_000
    );
    expect(
      order({ kind: 'video', modelId: 'wan22-5b-fast-t2v', prompt: 'a fox', resolution: '720p' })
    ).toBe(25_000);
    process.env.GPU_COMMUNITY_PRICE_720P_USD = 'oops';
    expect(
      order({ kind: 'video', modelId: 'wan22-5b-fast-t2v', prompt: 'a fox', resolution: '720p' })
    ).toBe(25_000);
    process.env.GPU_COMMUNITY_PRICE_720P_USD = '0.05';
    expect(
      order({ kind: 'video', modelId: 'wan22-5b-fast-t2v', prompt: 'a fox', resolution: '720p' })
    ).toBe(50_000);
    for (const m of SHARED_MODELS) expect(startingPriceMicros(m.id)).toBeGreaterThan(0);
  });

  it('gives the host its share of every price', () => {
    const t = orderTerms(
      sharedOrderSchema.parse({ kind: 'image', modelId: 'z-image-turbo', prompt: 'x y z' })
    );
    expect(t.hostMicros).toBeLessThanOrEqual(t.priceMicros);
    expect(t.hostMicros).toBeGreaterThan(0);
  });

  it('offers only tested models unless told otherwise', () => {
    expect(offeredModels().every((m) => m.tested)).toBe(true);
    process.env.GPU_COMMUNITY_UNTESTED = 'true';
    expect(offeredModels()).toHaveLength(SHARED_MODELS.length);
  });

  it('refuses orders outside the limits', () => {
    const bad = [
      { kind: 'image', modelId: 'ace-step-1.5', prompt: 'a fox' },
      { kind: 'music', modelId: 'ace-step-1.5', prompt: 'lofi', seconds: 600 },
      { kind: 'image', modelId: 'flux2-klein-4b', prompt: 'x'.repeat(2001) },
      { kind: 'video', modelId: 'wan22-5b-fast-t2v', prompt: 'a fox', resolution: '1080p' },
    ];
    for (const o of bad)
      expect(sharedOrderSchema.safeParse(o).success, JSON.stringify(o)).toBe(false);
  });
});
