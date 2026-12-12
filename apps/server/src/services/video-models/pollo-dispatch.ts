/**
 * Pollo.ai dispatch: maps a LOAR video request onto one Pollo model's schema
 * and records the real provider cost Pollo reports.
 *
 * Shared by the inline dispatch path (generation.routes.ts) and the
 * queue-based worker (generation.worker.ts) so the two can't drift.
 */
import { polloService, snapPolloDuration, snapPolloResolution, usesPolloRefs } from '../pollo';
import type { VideoModelConfig } from './types';

export interface PolloDispatchInput {
  prompt: string;
  imageUrl?: string;
  endImageUrl?: string;
  /** Cast / reference-bundle images. Sent as `refs` on models that support it. */
  referenceImageUrls?: string[];
  durationSec?: number;
  resolution?: string;
  aspectRatio?: string;
  audio?: boolean;
  negativePrompt?: string;
  signal?: AbortSignal;
}

export async function dispatchPollo(
  model: VideoModelConfig,
  input: PolloDispatchInput,
  apiKey: string | undefined
): Promise<{ id: string; status: string; videoUrl?: string; error?: string }> {
  if (!model.polloModelPath) {
    return { id: '', status: 'failed', error: `Model ${model.id} has no Pollo path configured` };
  }
  const aspect =
    input.aspectRatio && model.supportedAspectRatios.includes(input.aspectRatio)
      ? input.aspectRatio
      : model.supportedAspectRatios[0];

  // An explicit start frame wins (shot continuity). Otherwise cast images go
  // in as identity refs when the model supports it, or become the first
  // frame on models that don't (the pre-refs behaviour).
  const refsCfg = model.polloOptions?.refs;
  const castUrls = input.referenceImageUrls?.filter(Boolean) ?? [];
  const useRefs = usesPolloRefs({
    imageUrl: input.imageUrl,
    referenceImageUrls: castUrls,
    options: model.polloOptions,
  });
  const imageUrl = input.imageUrl ?? (useRefs ? undefined : castUrls[0]);
  const resolutions = (useRefs && refsCfg?.resolutions) || model.supportedResolutions;
  const resolution = snapPolloResolution(input.resolution, resolutions);
  const generateAudio = model.supportsAudio ? Boolean(input.audio) : undefined;
  let durations = (useRefs && refsCfg?.durations) || model.supportedDurations;
  const opts = model.polloOptions ?? {};
  const resCap = opts.maxDurationAt?.[resolution];
  if (resCap !== undefined) durations = durations.filter((d) => d <= resCap);
  if (opts.audioRequiredAbove !== undefined && !generateAudio) {
    durations = durations.filter((d) => d <= opts.audioRequiredAbove!);
  }

  const result = await polloService.generateVideo({
    apiKey,
    modelPath: model.polloModelPath,
    prompt: input.prompt,
    imageUrl,
    endImageUrl: input.endImageUrl,
    referenceImageUrls: useRefs ? castUrls : undefined,
    durationSec: snapPolloDuration(input.durationSec, durations),
    resolution,
    aspectRatio: aspect,
    generateAudio,
    negativePrompt: input.negativePrompt,
    options: model.polloOptions,
    signal: input.signal,
  });

  if (result.status === 'completed') {
    const { recordProviderCost } = await import('../cost-tracker');
    await recordProviderCost({
      provider: 'pollo',
      model: model.id,
      kind: 'video_gen',
      costUsd: result.actualCostUsd ?? model.providerCostUsd,
      extra: {
        taskId: result.id,
        polloModelPath: model.polloModelPath,
        credits: result.credits ?? null,
        variant: useRefs ? 'reference_to_video' : imageUrl ? 'image_to_video' : 'text_to_video',
        refCount: useRefs ? Math.min(castUrls.length, refsCfg!.maxImages) : 0,
        estimatedCostUsd: model.providerCostUsd,
      },
    }).catch((err) => console.warn('[pollo] recordProviderCost failed:', (err as Error).message));
  }

  return { id: result.id, status: result.status, videoUrl: result.videoUrl, error: result.error };
}
