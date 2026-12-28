import { describe, expect, test } from 'vitest';
import {
  buildModelGraph,
  downloadBytes,
  MODELS,
  modelById,
  modelsFor,
  UPSCALER,
  type GpuModel,
} from './gpu-models.js';
import { FAST_LORA, MODEL_FILES, WORKFLOWS } from './gpu-workflows.js';

/** ComfyUI models. Voice engines run outside ComfyUI and are checked below. */
const all = (MODELS as readonly GpuModel[]).filter((m) => !m.engine);
const voices = (MODELS as readonly GpuModel[]).filter((m) => m.kind === 'voice');
const image = { prompt: 'a red fox', width: 1024, height: 768, seed: 7, upscale: false };
const video = {
  prompt: 'a red fox',
  negativePrompt: 'blur',
  width: 832,
  height: 480,
  length: 81,
  seed: 7,
};
const music = { tags: 'lofi piano', lyrics: '[instrumental]', seconds: 60, bpm: 90, seed: 7 };
const paramsFor = (m: GpuModel) =>
  m.kind === 'image' ? image : m.kind === 'music' ? music : video;

describe('catalog', () => {
  test('ids are unique and never collide with the older Wan workflows', () => {
    const ids = all.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const w of WORKFLOWS) if (w !== 'wan22-5b-fast-t2v') expect(ids).not.toContain(w);
  });

  test('every file is pinned to a commit and has a full SHA-256', () => {
    for (const m of all) {
      expect(m.files.length).toBeGreaterThan(0);
      for (const f of m.files) {
        expect(f.url).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
        expect(f.url.endsWith(`/${f.name}`)).toBe(true);
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(f.bytes).toBeGreaterThan(1_000_000);
      }
    }
  });

  test('a file shared by two models is the same file in both', () => {
    const byName = new Map<string, string>();
    for (const f of all.flatMap((m) => m.files)) {
      expect(byName.get(f.name) ?? f.sha256).toBe(f.sha256);
      byName.set(f.name, f.sha256);
    }
  });

  test('the current Wan model matches the files the agent already checks', () => {
    const names = modelById('wan22-5b-fast-t2v')!.files.map((f) => f.name);
    for (const { file } of Object.values(MODEL_FILES)) expect(names).toContain(file);
    expect(names).toContain(FAST_LORA.file);
  });

  test('untested models are not offered', () => {
    expect(modelsFor(16).every((m) => m.tested)).toBe(true);
    // 8-10 GB cards get the image and music models (capped 8 GB runs, checked by eye),
    // plus the voice engines, which the CLI installs rather than downloading files.
    expect(
      modelsFor(10)
        .map((m) => m.id)
        .sort()
    ).toEqual(['ace-step-1.5', 'chatterbox', 'flux2-klein-4b', 'kokoro-82m', 'z-image-turbo']);
    expect(modelsFor(8, { includeUntested: true }).map((m) => m.id)).toContain('flux2-klein-4b');
    expect(modelsFor(8, { includeUntested: true }).map((m) => m.id)).not.toContain(
      'wan22-5b-fast-t2v'
    );
  });

  test('shared files are downloaded once', () => {
    const klein = modelById('flux2-klein-4b')!;
    const z = modelById('z-image-turbo')!;
    expect(downloadBytes([klein, z])).toBeLessThan(downloadBytes([klein]) + downloadBytes([z]));
  });
});

describe('voice', () => {
  test('voice models are installed by the CLI, not downloaded as ComfyUI files', () => {
    expect(voices.map((m) => m.id)).toEqual(['kokoro-82m', 'chatterbox']);
    for (const m of voices) {
      expect(m.kind).toBe('voice');
      expect(m.files).toEqual([]);
      expect(m.nodes).toEqual([]);
      expect(() => buildModelGraph(m.id, {} as never)).toThrow(/outside ComfyUI/);
    }
  });
});

describe('graphs', () => {
  test.each(all.map((m) => [m.id, m] as const))('%s: links point at real nodes', (_, m) => {
    const g = buildModelGraph(m.id, paramsFor(m) as never) as Record<string, any>;
    for (const node of Object.values(g)) {
      for (const v of Object.values(node.inputs)) {
        if (Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'number') {
          expect(g).toHaveProperty([v[0]]);
        }
      }
    }
    const types = new Set(Object.values(g).map((node) => node.class_type));
    for (const need of m.nodes) expect(types).toContain(need);
  });

  test.each(all.map((m) => [m.id, m] as const))('%s: loads only its own files', (_, m) => {
    const g = buildModelGraph(m.id, paramsFor(m) as never) as Record<string, any>;
    const names = new Set(m.files.map((f) => f.name));
    for (const node of Object.values(g)) {
      for (const [k, v] of Object.entries(node.inputs)) {
        if (/_name\d?$/.test(k) && typeof v === 'string' && v.endsWith('.safetensors')) {
          expect(names).toContain(v);
        }
      }
    }
  });

  test('upscaling adds a 4x step and saves its result', () => {
    const g = buildModelGraph('z-image-turbo', { ...image, upscale: true }) as Record<string, any>;
    expect(g.upscaler.inputs.model_name).toBe(UPSCALER.name);
    expect(g.save.inputs.images).toEqual(['upscaled', 0]);
    const plain = buildModelGraph('z-image-turbo', image) as Record<string, any>;
    expect(plain.upscaler).toBeUndefined();
  });

  test('refuses unknown models and out-of-range values', () => {
    expect(() => buildModelGraph('sdxl', image)).toThrow(/unknown workflow/);
    expect(() => buildModelGraph('flux2-klein-4b', { ...image, width: 1000 })).toThrow(/16/);
    expect(() => buildModelGraph('flux2-klein-4b', { ...image, height: 4096 })).toThrow(/range/);
    expect(() => buildModelGraph('ace-step-1.5', { ...music, seconds: 900 })).toThrow(/range/);
    expect(() => buildModelGraph('wan21-1.3b-t2v', { ...video, length: 121 })).toThrow(/range/);
    expect(() =>
      buildModelGraph('flux2-klein-4b', { ...image, prompt: { evil: 1 } as never })
    ).toThrow(/invalid/);
  });

  test('the older Wan ids still build', () => {
    const g = buildModelGraph('wan22-5b-t2v', video) as Record<string, any>;
    expect(g['3'].class_type).toBe('KSampler');
  });
});
