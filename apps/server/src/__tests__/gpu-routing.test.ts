import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeModel } from '../services/video-models/router';
import { getModelById } from '../services/video-models';
import { computeModelUsability } from '../services/provider-keys';
import { buildGpuJob, localComfyConfigured } from '../services/gpu-agent';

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
