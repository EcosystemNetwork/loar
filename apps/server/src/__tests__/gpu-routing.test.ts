import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeModel } from '../services/video-models/router';
import { getModelById } from '../services/video-models';
import { computeModelUsability } from '../services/provider-keys';
import { buildGpuJob, localComfyConfigured, mayShareOn, pickOwnVideo } from '../services/gpu-agent';
import { routeModel as routeAudio, getModelById as getAudioModel } from '../services/audio-models';

afterEach(() => vi.unstubAllEnvs());

describe('own-GPU models', () => {
  it('are never auto-routed, even when constraints have to be relaxed', () => {
    for (const durationSec of [5, 999]) {
      for (const latencyPreference of ['fast', 'balanced', 'quality'] as const) {
        for (const mode of ['text_to_video', 'image_to_video'] as const) {
          const d = routeModel({ mode, durationSec, latencyPreference, costBudget: 'low' } as any);
          for (const id of [d.chosenModelId, ...d.fallbackModelIds]) {
            expect(getModelById(id)?.provider).not.toBe('comfyui');
          }
        }
      }
    }
  });

  it('are locked until there is a GPU to run them', () => {
    expect(computeModelUsability('comfyui', new Set())).toMatchObject({ usableByMe: false });
    expect(computeModelUsability('comfyui', new Set(['comfyui'])).usableByMe).toBe(true);
  });

  it('only assume a localhost ComfyUI outside production', () => {
    vi.stubEnv('COMFYUI_BASE_URL', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(localComfyConfigured()).toBe(false);
    vi.stubEnv('COMFYUI_BASE_URL', 'http://10.0.0.2:8188');
    expect(localComfyConfigured()).toBe(true);
  });

  it('use a cast reference as the start frame', () => {
    const job = buildGpuJob({ prompt: 'x', durationSec: 3 }, ['https://cdn.test/a.png']);
    expect(job).toMatchObject({ workflow: 'wan22-5b-i2v', imageUrl: 'https://cdn.test/a.png' });
    expect(job.params.length).toBe(73);
  });
});

describe('own-GPU video plan', () => {
  const WAN = ['wan22-5b-t2v', 'wan22-5b-i2v', 'wan22-5b-fast-t2v'];
  const agent = (vramGb: number | null, workflows = WAN, online = true) => ({
    online,
    vramMb: vramGb === null ? null : vramGb * 1024,
    workflows,
  });
  const text = { explicitImage: false, castImage: false, resolution: '720p' };

  it('is null with no machine online', () => {
    expect(pickOwnVideo([], text)).toBeNull();
    expect(pickOwnVideo([agent(16, WAN, false)], text)).toBeNull();
  });

  it('keeps the full graph at the asked size on a 16 GB card', () => {
    expect(pickOwnVideo([agent(16)], text)).toEqual({
      workflow: 'wan22-5b-t2v',
      useImage: false,
      resolution: '720p',
    });
  });

  it('gives a 10 GB card the fast graph at 480p', () => {
    expect(pickOwnVideo([agent(10)], text)).toEqual({
      workflow: 'wan22-5b-fast-t2v',
      useImage: false,
      resolution: '480p',
    });
  });

  it('animates start images only on 16 GB cards', () => {
    const image = { ...text, explicitImage: true };
    expect(pickOwnVideo([agent(16)], image)?.workflow).toBe('wan22-5b-i2v');
    expect(() => pickOwnVideo([agent(10)], image)).toThrow(/16 GB/);
  });

  it('drops a cast reference rather than failing on a small card', () => {
    const plan = pickOwnVideo([agent(10)], { ...text, castImage: true })!;
    expect(plan).toMatchObject({ workflow: 'wan22-5b-fast-t2v', useImage: false });
    const job = buildGpuJob({ prompt: 'x', resolution: '720p' }, ['https://cdn.test/a.png'], plan);
    expect(job.imageUrl).toBeUndefined();
    expect([job.params.width, job.params.height]).toEqual([832, 480]);
  });

  it('says to finish downloading when Wan is missing', () => {
    expect(() => pickOwnVideo([agent(10, ['flux2-klein-4b'])], text)).toThrow(/downloading/);
  });

  it('never shares Wan 2.2 clips to a small card', () => {
    expect(mayShareOn(10 * 1024, 'wan22-5b-fast-t2v')).toBe(false);
    expect(mayShareOn(16 * 1024, 'wan22-5b-fast-t2v')).toBe(true);
    expect(mayShareOn(10 * 1024, 'ace-step-1.5')).toBe(true);
  });
});

describe('own-GPU music', () => {
  it('is registered as a free comfyui model', () => {
    expect(getAudioModel('local-ace-step')).toMatchObject({
      provider: 'comfyui',
      gpuModelId: 'ace-step-1.5',
      creditCost: 0,
    });
  });

  it('is never auto-routed, even as the fallback', () => {
    for (const durationSec of [10, 999]) {
      for (const mode of ['text_to_music', 'text_to_sound'] as const) {
        const d = routeAudio({ mode, durationSec } as any);
        for (const id of [d.chosenModelId, ...d.fallbackModelIds]) {
          expect(getAudioModel(id)?.provider).not.toBe('comfyui');
        }
      }
    }
  });
});
