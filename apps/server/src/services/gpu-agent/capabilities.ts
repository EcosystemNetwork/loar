/**
 * What the caller's own GPUs can make right now, with the ids and procedures an
 * API key or the MCP server uses to ask for it. Shared GPUs are not included.
 */
import { IMAGE_MODELS } from '../image-models/registry';
import { AUDIO_MODELS } from '../audio-models/registry';
import { VIDEO_MODELS } from '../video-models/registry';
import { GPU_OFFLINE_MESSAGE, ownGpuMissing, pickOwnVideo } from './index';
import { KOKORO_VOICES, LOCAL_MODELS } from './models';
import type { GpuStore } from './store';

type Agent = Awaited<ReturnType<GpuStore['listAgents']>>[number];

export interface GpuCapability {
  kind: 'image' | 'video' | 'music' | 'voice';
  /** Pass as `selectedModelId` with `routingMode: 'manual'`; voice takes it as `modelId`. */
  modelId: string;
  name: string;
  /** tRPC mutation that runs it. */
  procedure: string;
  /** API key scope that mutation needs. */
  scope: string;
  ready: boolean;
  /** What to do about it when it isn't ready. */
  reason: string | null;
  mode?: 'text_to_video' | 'image_to_video';
  /** Video only: the largest size the online cards render. */
  maxResolution?: string;
}

export function gpuCapabilities(agents: readonly Agent[]) {
  const online = agents.filter((a) => a.online);
  const refusal = (workflow: string): string | null => {
    if (!online.length) return GPU_OFFLINE_MESSAGE;
    const ready = online.some((a) => (a.workflows as string[]).includes(workflow));
    return ready ? null : ownGpuMissing(workflow);
  };
  const entry = (
    base: Omit<GpuCapability, 'ready' | 'reason'>,
    reason: string | null
  ): GpuCapability => ({ ...base, ready: reason === null, reason });

  const models: GpuCapability[] = [];
  for (const m of IMAGE_MODELS) {
    if (m.provider !== 'comfyui' || !m.gpuModelId || !m.isEnabled) continue;
    models.push(
      entry(
        {
          kind: 'image',
          modelId: m.id,
          name: m.displayName,
          procedure: 'image.generate',
          scope: 'generation.image',
        },
        refusal(m.gpuModelId)
      )
    );
  }
  for (const m of VIDEO_MODELS) {
    if (m.provider !== 'comfyui' || !m.isEnabled) continue;
    const mode = m.mode.includes('image_to_video') ? 'image_to_video' : 'text_to_video';
    let reason: string | null = GPU_OFFLINE_MESSAGE;
    let maxResolution: string | undefined;
    try {
      // The same choice generation.generate makes, so the two can't disagree.
      const plan = pickOwnVideo(agents, {
        explicitImage: mode === 'image_to_video',
        castImage: false,
        resolution: '720p',
      });
      if (plan) {
        reason = null;
        maxResolution = plan.resolution;
      }
    } catch (err) {
      reason = (err as Error).message;
    }
    models.push(
      entry(
        {
          kind: 'video',
          modelId: m.id,
          name: m.displayName,
          procedure: 'generation.generate',
          scope: 'generation.video',
          mode,
          ...(maxResolution && { maxResolution }),
        },
        reason
      )
    );
  }
  for (const m of AUDIO_MODELS) {
    if (m.provider !== 'comfyui' || !m.gpuModelId || !m.isEnabled) continue;
    models.push(
      entry(
        {
          kind: 'music',
          modelId: m.id,
          name: m.displayName,
          procedure: 'audio.generate',
          scope: 'generation.audio',
        },
        refusal(m.gpuModelId)
      )
    );
  }
  for (const m of LOCAL_MODELS) {
    if (m.kind !== 'voice') continue;
    models.push(
      entry(
        {
          kind: 'voice',
          modelId: m.id,
          name: m.label,
          procedure: 'voice.synthesizeLocal',
          scope: 'generation.voice',
        },
        refusal(m.id)
      )
    );
  }

  return {
    connected: online.length > 0,
    machines: agents.map((a) => ({
      name: a.name,
      gpuName: a.gpuName,
      vramMb: a.vramMb,
      online: a.online,
      lastSeenAt: a.lastSeenAt,
      completedJobs: a.completedJobs,
    })),
    models,
    /** Preset voices for `kokoro-82m`. */
    voices: KOKORO_VOICES,
  };
}
